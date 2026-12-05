package api

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/smtp"
	"os"
	"strings"
	"time"
)

// Mailer sends plain-text email. Without SMTP settings it prints the message to the API log, which is
// how invite and password-reset links are read during local development.
type Mailer interface {
	Send(to, subject, body string) error
	Live() bool
}

type logMailer struct{}

func (logMailer) Send(to, subject, body string) error {
	log.Printf("mail (not sent, SMTP not set) to=%s subject=%q\n%s", to, subject, body)
	return nil
}
func (logMailer) Live() bool { return false }

type smtpMailer struct{ host, port, user, pass, from string }

func (m smtpMailer) Send(to, subject, body string) error {
	if strings.ContainsAny(to, "\r\n") || strings.ContainsAny(subject, "\r\n") {
		return fmt.Errorf("invalid header value")
	}
	from := addrOnly(m.from)
	domain := from[strings.LastIndex(from, "@")+1:]
	msg := "From: " + m.from + "\r\nTo: " + to + "\r\nSubject: " + mime.QEncoding.Encode("utf-8", subject) +
		"\r\nDate: " + time.Now().Format(time.RFC1123Z) +
		"\r\nMessage-ID: <" + randomToken(16) + "@" + domain + ">" +
		"\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n" +
		strings.ReplaceAll(strings.ReplaceAll(body, "\r\n", "\n"), "\n", "\r\n")

	// A slow mail server must not hang sign-up or password reset.
	addr := net.JoinHostPort(m.host, m.port)
	var conn net.Conn
	var err error
	if m.port == "465" {
		conn, err = tls.DialWithDialer(&net.Dialer{Timeout: 10 * time.Second}, "tcp", addr, &tls.Config{ServerName: m.host})
	} else {
		conn, err = net.DialTimeout("tcp", addr, 10*time.Second)
	}
	if err != nil {
		return err
	}
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	c, err := smtp.NewClient(conn, m.host)
	if err != nil {
		conn.Close()
		return err
	}
	defer c.Close()
	if ok, _ := c.Extension("STARTTLS"); ok {
		if err := c.StartTLS(&tls.Config{ServerName: m.host}); err != nil {
			return err
		}
	}
	if m.user != "" {
		if err := c.Auth(smtp.PlainAuth("", m.user, m.pass, m.host)); err != nil {
			return err
		}
	}
	if err := c.Mail(from); err != nil {
		return err
	}
	if err := c.Rcpt(to); err != nil {
		return err
	}
	wc, err := c.Data()
	if err != nil {
		return err
	}
	if _, err := wc.Write([]byte(msg)); err != nil {
		return err
	}
	if err := wc.Close(); err != nil {
		return err
	}
	return c.Quit()
}
func (smtpMailer) Live() bool { return true }

func addrOnly(from string) string {
	if i := strings.LastIndex(from, "<"); i >= 0 {
		return strings.TrimSuffix(from[i+1:], ">")
	}
	return from
}

// postalMailer sends through a Postal server's HTTP API (POSTAL_URL + POSTAL_KEY, a server API key).
type postalMailer struct{ base, key, from string }

func (m postalMailer) Send(to, subject, body string) error {
	if strings.ContainsAny(to, "\r\n") || strings.ContainsAny(subject, "\r\n") {
		return fmt.Errorf("invalid header value")
	}
	payload, _ := json.Marshal(map[string]any{"to": []string{to}, "from": m.from, "subject": subject, "plain_body": body,
		"headers": map[string]string{"Auto-Submitted": "auto-generated"}})
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "POST", m.base+"/api/v1/send/message", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Server-API-Key", m.key)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	var out struct {
		Status string `json:"status"`
		Data   struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"data"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&out)
	if res.StatusCode != 200 || out.Status != "success" {
		return fmt.Errorf("postal: %d %s %s %s", res.StatusCode, out.Status, out.Data.Code, out.Data.Message)
	}
	return nil
}
func (postalMailer) Live() bool { return true }

// MailLive: real sending is on in production, and in development only with MAIL_LIVE=1, so test sign-ups
// with made-up addresses don't bounce off the real mail server and hurt its reputation.
func mailLive() bool {
	return os.Getenv("APP_ENV") == "production" || os.Getenv("MAIL_LIVE") == "1"
}

func mailerFromEnv() Mailer {
	from := os.Getenv("MAIL_FROM")
	if base, key := strings.TrimRight(os.Getenv("POSTAL_URL"), "/"), os.Getenv("POSTAL_KEY"); base != "" && key != "" {
		if !mailLive() {
			log.Printf("mail: Postal is set but not used in development; emails go to this log (MAIL_LIVE=1 sends for real)")
			return logMailer{}
		}
		if from == "" {
			from = "Restrodine <noreply@restrodine.net>"
		}
		log.Printf("mail: sending through Postal at %s as %s", base, from)
		return postalMailer{base: base, key: key, from: from}
	}
	host := os.Getenv("SMTP_HOST")
	if host == "" {
		return logMailer{}
	}
	if !mailLive() {
		log.Printf("mail: SMTP is set but not used in development; emails go to this log (MAIL_LIVE=1 sends for real)")
		return logMailer{}
	}
	port := os.Getenv("SMTP_PORT")
	if port == "" {
		port = "587"
	}
	if from == "" {
		from = "Restrodine <noreply@restrodine.net>"
	}
	return smtpMailer{host: host, port: port, user: os.Getenv("SMTP_USER"), pass: os.Getenv("SMTP_PASS"), from: from}
}
