// Command restrodine-print runs on a computer at the restaurant (the billing PC is fine) and prints
// Restrodine's kitchen tickets and bills on receipt printers on the same network. It only makes outgoing
// connections: to Restrodine for jobs, and to each printer on its port (usually 9100).
//
//	restrodine-print --url https://restrodine.net/api --token rdp_...   (first run; settings are saved)
//	restrodine-print                                                     (later runs)
package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const version = "1.0.0"

type config struct {
	URL   string `json:"url"`
	Token string `json:"token"`
}

type job struct {
	ID      string `json:"id"`
	Printer string `json:"printer"`
	Address string `json:"address"`
	Copies  int    `json:"copies"`
	Data    string `json:"data"`
}

func main() {
	url := flag.String("url", "", "Restrodine API address, for example https://restrodine.net/api")
	token := flag.String("token", "", "the agent token from Devices > Printers (starts with rdp_)")
	flag.Parse()
	log.SetFlags(log.Ldate | log.Ltime)

	path := configPath()
	cfg := load(path)
	if *url != "" {
		cfg.URL = *url
	}
	if *token != "" {
		cfg.Token = *token
	}
	if cfg.URL == "" || cfg.Token == "" {
		cfg = ask(cfg)
	}
	cfg.URL = strings.TrimRight(strings.TrimSpace(cfg.URL), "/")
	if !strings.HasPrefix(cfg.Token, "rdp_") {
		log.Fatal("The token should start with rdp_. Copy it from Devices > Printers in Restrodine.")
	}
	if err := save(path, cfg); err != nil {
		log.Printf("couldn't save settings to %s: %v", path, err)
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	log.Printf("Restrodine Print %s connected to %s. Leave this running; close it to stop printing.", version, cfg.URL)

	client := &http.Client{Timeout: 45 * time.Second}
	wait := time.Second
	for {
		select {
		case <-stop:
			log.Print("stopped")
			return
		default:
		}
		jobs, err := fetch(client, cfg)
		if err != nil {
			log.Printf("can't reach Restrodine: %v (trying again in %s)", err, wait)
			time.Sleep(wait)
			if wait < 30*time.Second {
				wait *= 2
			}
			continue
		}
		wait = time.Second
		for _, j := range jobs {
			perr := printJob(j)
			if perr != nil {
				log.Printf("%s: %v", j.Printer, perr)
			} else {
				log.Printf("printed on %s", j.Printer)
			}
			if err := report(client, cfg, j.ID, perr); err != nil {
				log.Printf("couldn't report job %s: %v", j.ID, err)
			}
		}
	}
}

func fetch(c *http.Client, cfg config) ([]job, error) {
	req, _ := http.NewRequest("GET", cfg.URL+"/agent/jobs", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	req.Header.Set("X-Agent-Version", version)
	res, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if res.StatusCode == 401 {
		time.Sleep(60 * time.Second)
		return nil, errors.New("this agent was removed or the token is wrong; add it again under Devices > Printers and run with --token")
	}
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("status %d: %s", res.StatusCode, strings.TrimSpace(string(body)))
	}
	var out struct{ Jobs []job }
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, err
	}
	return out.Jobs, nil
}

func printJob(j job) error {
	data, err := base64.StdEncoding.DecodeString(j.Data)
	if err != nil {
		return err
	}
	conn, err := net.DialTimeout("tcp", j.Address, 5*time.Second)
	if err != nil {
		return fmt.Errorf("printer at %s didn't answer: check it's on and the IP address is right", j.Address)
	}
	defer conn.Close()
	_ = conn.SetWriteDeadline(time.Now().Add(20 * time.Second))
	copies := j.Copies
	if copies < 1 {
		copies = 1
	}
	for i := 0; i < copies; i++ {
		if _, err := conn.Write(data); err != nil {
			return fmt.Errorf("sending to the printer failed: %v", err)
		}
	}
	return nil
}

func report(c *http.Client, cfg config, id string, perr error) error {
	body := map[string]any{"ok": perr == nil}
	if perr != nil {
		body["error"] = perr.Error()
	}
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", cfg.URL+"/agent/jobs/"+id, bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	req.Header.Set("Content-Type", "application/json")
	res, err := c.Do(req)
	if err != nil {
		return err
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("status %d", res.StatusCode)
	}
	return nil
}

func configPath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "restrodine-print", "config.json")
}

func load(path string) config {
	var c config
	if b, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(b, &c)
	}
	return c
}

func save(path string, c config) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	return os.WriteFile(path, b, 0o600)
}

func ask(c config) config {
	in := bufio.NewReader(os.Stdin)
	fmt.Println("Restrodine Print setup. Find both values under Devices > Printers in Restrodine.")
	if c.URL == "" {
		fmt.Print("Restrodine address (press Enter for https://restrodine.net/api): ")
		v, _ := in.ReadString('\n')
		c.URL = strings.TrimSpace(v)
		if c.URL == "" {
			c.URL = "https://restrodine.net/api"
		}
	}
	if c.Token == "" {
		fmt.Print("Agent token (rdp_...): ")
		v, _ := in.ReadString('\n')
		c.Token = strings.TrimSpace(v)
	}
	return c
}
