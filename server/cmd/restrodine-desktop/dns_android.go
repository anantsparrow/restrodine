//go:build android

package main

import (
	"context"
	"net"
	"os"
	"strings"
	"time"
)

// On Android a Go program has no /etc/resolv.conf to find DNS servers in, so it couldn't look up
// restrodine.net. The app passes the phone's current DNS servers in RD_DNS (comma separated); public
// resolvers are tried after them.
func init() {
	servers := []string{}
	for _, s := range strings.Split(os.Getenv("RD_DNS"), ",") {
		if s = strings.TrimSpace(s); s != "" {
			servers = append(servers, net.JoinHostPort(strings.Trim(s, "[]"), "53"))
		}
	}
	servers = append(servers, "1.1.1.1:53", "8.8.8.8:53")
	d := net.Dialer{Timeout: 3 * time.Second}
	net.DefaultResolver = &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			var last error
			for _, s := range servers {
				c, err := d.DialContext(ctx, network, s)
				if err == nil {
					return c, nil
				}
				last = err
			}
			return nil, last
		},
	}
}
