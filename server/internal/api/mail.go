package api

import (
	"fmt"
	"log"
	"net/smtp"
	"os"
	"strings"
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
	msg := "From: " + m.from + "\r\nTo: " + to + "\r\nSubject: " + subject + "\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n" + body
	var auth smtp.Auth
	if m.user != "" {
		auth = smtp.PlainAuth("", m.user, m.pass, m.host)
	}
	return smtp.SendMail(m.host+":"+m.port, auth, addrOnly(m.from), []string{to}, []byte(msg))
}
func (smtpMailer) Live() bool { return true }

func addrOnly(from string) string {
	if i := strings.LastIndex(from, "<"); i >= 0 {
		return strings.TrimSuffix(from[i+1:], ">")
	}
	return from
}

func mailerFromEnv() Mailer {
	host := os.Getenv("SMTP_HOST")
	if host == "" {
		return logMailer{}
	}
	port := os.Getenv("SMTP_PORT")
	if port == "" {
		port = "587"
	}
	from := os.Getenv("MAIL_FROM")
	if from == "" {
		from = "Restrodine <no-reply@localhost>"
	}
	return smtpMailer{host: host, port: port, user: os.Getenv("SMTP_USER"), pass: os.Getenv("SMTP_PASS"), from: from}
}
