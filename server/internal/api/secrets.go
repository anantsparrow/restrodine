package api

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"errors"
)

// seal encrypts a secret (a restaurant's gateway key) with AES-256-GCM under a key derived from APP_SECRET.
func (s *Server) seal(plain string) ([]byte, error) {
	gcm, err := s.gcm()
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, []byte(plain), []byte("restrodine:gateway")), nil
}

func (s *Server) open(sealed []byte) (string, error) {
	gcm, err := s.gcm()
	if err != nil {
		return "", err
	}
	if len(sealed) < gcm.NonceSize() {
		return "", errors.New("sealed value too short")
	}
	plain, err := gcm.Open(nil, sealed[:gcm.NonceSize()], sealed[gcm.NonceSize():], []byte("restrodine:gateway"))
	return string(plain), err
}

func (s *Server) gcm() (cipher.AEAD, error) {
	if len(s.Cfg.AppSecret) < 32 {
		return nil, errors.New("APP_SECRET must be at least 32 characters to store gateway keys")
	}
	key := sha256.Sum256([]byte("restrodine/v1/" + s.Cfg.AppSecret))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
