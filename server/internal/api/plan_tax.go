package api

import (
	"context"
	"math"
)

// Plan payments from restaurants in India carry GST on top of the plan price; restaurants outside
// India pay no GST (export of services). Same state as the seller: CGST + SGST; otherwise IGST.
// The place of supply is the state in the restaurant's GSTIN, or the seller's state without one.

type planTax struct {
	Subtotal, Tax, CGST, SGST, IGST int64
	RateBP                          int
	PlaceOfSupply                   string
	BuyerGSTIN, BuyerLegalName      *string
}

func (p planTax) Total() int64 { return p.Subtotal + p.Tax }

// taxOn works out GST on a plan price for a restaurant.
func (s *Server) taxOn(ctx context.Context, restaurantID string, price int64) (planTax, error) {
	var country string
	var gstin, legal *string
	if err := s.DB.QueryRow(ctx, `SELECT country, tax_id, legal_name FROM restaurants WHERE id::text=$1`, restaurantID).Scan(&country, &gstin, &legal); err != nil {
		return planTax{}, err
	}
	out := planTax{Subtotal: price, BuyerGSTIN: gstin, BuyerLegalName: legal}
	rate := s.gstRateBP(country)
	if rate == 0 || price <= 0 {
		return out, nil
	}
	out.RateBP = rate
	out.Tax = int64(math.Round(float64(price) * float64(rate) / 10000))
	out.split(s.Cfg.SellerStateCode)
	return out, nil
}

// taxFromTotal splits an amount that already includes GST (a bank transfer recorded by an admin).
func (s *Server) taxFromTotal(ctx context.Context, restaurantID string, total int64) (planTax, error) {
	t, err := s.taxOn(ctx, restaurantID, total)
	if err != nil || t.RateBP == 0 {
		return t, err
	}
	t.Subtotal = int64(math.Round(float64(total) * 10000 / float64(10000+t.RateBP)))
	t.Tax = total - t.Subtotal
	t.CGST, t.SGST, t.IGST = 0, 0, 0
	t.split(s.Cfg.SellerStateCode)
	return t, nil
}

func (p *planTax) split(sellerState string) {
	p.PlaceOfSupply = sellerState
	if code, _ := stateOf(p.BuyerGSTIN); code != "" {
		p.PlaceOfSupply = code
	}
	if p.PlaceOfSupply == sellerState {
		p.CGST = p.Tax / 2
		p.SGST = p.Tax - p.CGST
	} else {
		p.IGST = p.Tax
	}
}

// gstRateBP is the GST rate in basis points for a restaurant's country: 0 outside India.
func (s *Server) gstRateBP(country string) int {
	if country != "IN" {
		return 0
	}
	return int(math.Round(s.Cfg.GSTPercent * 100))
}

const insertPaymentSQL = `INSERT INTO payments (restaurant_id, plan_id, cycle, amount, currency, gateway, status, created_by, note,
	subtotal, tax, tax_rate_bp, cgst, sgst, igst, place_of_supply, buyer_gstin, buyer_legal_name)
	VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`

func paymentArgs(restaurantID, planID, cycle, currency, gateway, userID string, note *string, t planTax) []any {
	var pos *string
	if t.PlaceOfSupply != "" && t.RateBP > 0 {
		pos = &t.PlaceOfSupply
	}
	return []any{restaurantID, planID, cycle, t.Total(), currency, gateway, userID, note,
		t.Subtotal, t.Tax, t.RateBP, t.CGST, t.SGST, t.IGST, pos, t.BuyerGSTIN, t.BuyerLegalName}
}
