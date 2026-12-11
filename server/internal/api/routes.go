package api

import "net/http"

func (s *Server) Routes() http.Handler {
	m := http.NewServeMux()
	h := func(pattern string, fn handler) { m.HandleFunc(pattern, s.wrap(fn)) }
	user := func(pattern string, fn handler) { h(pattern, s.requireUser(fn)) }
	admin := func(pattern string, fn handler) { h(pattern, s.requireSuperadmin(fn)) }
	// tenant routes: perm is the role permission needed ("" = any member), feature the plan feature ("" = none).
	// opsFeature: orders, bills, printing and taxes only exist for plans that take orders somewhere.
	// Plans with only the digital menu have none of these.
	const opsFeature = "pos|qr_ordering|kiosk"
	tenant := func(pattern, perm, feature string, fn handler) {
		h(pattern, s.requireTenant(tenantOpts{perm: perm, feature: feature}, fn))
	}
	// Reachable even after the subscription has ended, so the restaurant can pay and keep its details right.
	unlocked := func(pattern, perm string, fn handler) {
		h(pattern, s.requireTenant(tenantOpts{perm: perm, allowLock: true}, fn))
	}

	h("GET /healthz", func(w http.ResponseWriter, r *http.Request) error {
		if err := s.DB.Ping(r.Context()); err != nil {
			return Err(503, "db_down", "Database unreachable.")
		}
		return ok(w, map[string]any{"ok": true})
	})

	// Public
	h("GET /public/config", s.publicConfig)
	h("GET /public/plans", s.handlePublicPlans)
	h("GET /public/desktop-app", s.desktopApp)
	h("GET /public/android-app", s.androidApp)
	h("POST /auth/signup", s.signup)
	h("POST /auth/login", s.login)
	h("POST /auth/login/2fa", s.loginSecondStep)
	h("POST /auth/verify", s.verifyEmail)
	h("POST /auth/logout", s.logout)
	h("POST /auth/forgot", s.forgotPassword)
	h("POST /auth/reset", s.resetPassword)
	h("GET /invites/{token}", s.getInvite)
	h("POST /invites/{token}/accept", s.acceptInvite)
	h("POST /webhooks/stripe", s.stripeWebhook)
	h("POST /webhooks/razorpay", s.razorpayWebhook)
	// PayU posts these from its own site (and the browser comes back through the first): no session, no JSON.
	h("POST /billing/payu/return", s.payuReturn)
	h("POST /webhooks/payu", s.payuWebhook)
	if s.Cfg.PayUSimulator && !s.Cfg.Production() && s.PayU != nil {
		h("POST /dev/payu/pay", s.payuSimPay)
		h("POST /dev/payu/complete", s.payuSimComplete)
		h("POST /dev/payu/verify", s.payuSimVerify)
	}

	// Signed in
	user("GET /me", s.me)
	user("PATCH /me", s.updateMe)
	user("POST /me/password", s.changePassword)
	user("POST /me/restaurant", s.switchRestaurant)
	user("POST /me/verify/resend", s.resendVerification)
	user("GET /me/2fa", s.twoFactorStatus)
	user("POST /me/2fa/setup", s.twoFactorSetup)
	user("POST /me/2fa/enable", s.twoFactorEnable)
	user("POST /me/2fa/disable", s.twoFactorDisable)
	user("POST /me/2fa/recovery", s.twoFactorRecovery)

	// Restaurant workspace
	unlocked("GET /restaurant", "", s.getRestaurant)
	unlocked("PATCH /restaurant", "settings.manage", s.updateRestaurant)
	tenant("POST /restaurant/onboarding", "settings.manage", "", s.completeOnboarding)

	tenant("GET /branches", "", "", s.listBranches)
	tenant("POST /branches", "branches.manage", "", s.createBranch)
	tenant("PATCH /branches/{id}", "branches.manage", "", s.updateBranch)
	tenant("DELETE /branches/{id}", "branches.manage", "", s.deleteBranch)

	tenant("GET /roles", "staff.manage", "", s.listRoles)
	tenant("POST /roles", "staff.manage", "", s.createRole)
	tenant("PATCH /roles/{id}", "staff.manage", "", s.updateRole)
	tenant("DELETE /roles/{id}", "staff.manage", "", s.deleteRole)

	tenant("GET /staff", "staff.manage", "", s.listStaff)
	tenant("DELETE /staff-pins/{userId}", "staff.manage", "", s.clearPIN)
	tenant("GET /till-devices", "staff.manage", opsFeature, s.listTills)
	tenant("POST /till-devices", "staff.manage", opsFeature, s.createTill)
	tenant("DELETE /till-devices/{id}", "staff.manage", opsFeature, s.deleteTill)
	tenant("PUT /me/pin", "", "", s.setMyPIN)
	h("GET /till", s.getTill)
	h("POST /till/switch", s.tillSwitch)
	h("POST /till/lock", s.tillLock)
	tenant("POST /staff/invites", "staff.manage", "", s.createInvite)
	tenant("POST /staff/accounts", "staff.manage", "", s.createStaffAccount)
	tenant("POST /staff/{userId}/password", "staff.manage", "", s.setStaffPassword)
	tenant("DELETE /staff/invites/{id}", "staff.manage", "", s.revokeInvite)
	tenant("PATCH /staff/{userId}", "staff.manage", "", s.updateMember)
	tenant("DELETE /staff/{userId}", "staff.manage", "", s.removeMember)

	unlocked("GET /billing", "billing.manage", s.getBilling)
	unlocked("POST /billing/checkout", "billing.manage", s.checkout)
	unlocked("GET /billing/payments/{id}", "billing.manage", s.paymentStatus)
	unlocked("GET /billing/invoices/{id}", "billing.manage", s.invoice)
	unlocked("POST /billing/razorpay/verify", "billing.manage", s.verifyRazorpay)
	unlocked("GET /billing/simulator/{id}", "billing.manage", s.simulatorGet)
	unlocked("POST /billing/simulator/{id}", "billing.manage", s.simulatorComplete)

	// Phase 1: menu, tables, ordering, live orders
	tenant("POST /media", "", "menu|qr_ordering", s.uploadImage)
	m.HandleFunc("GET /media/{name}", s.serveMedia)

	tenant("GET /menu", "menu.view", "menu", s.getMenu)
	tenant("POST /menu/categories", "menu.manage", "menu", s.createCategory)
	tenant("PATCH /menu/categories/{id}", "menu.manage", "menu", s.updateCategory)
	tenant("DELETE /menu/categories/{id}", "menu.manage", "menu", s.deleteCategory)
	tenant("POST /menu/categories/reorder", "menu.manage", "menu", s.reorderCategories)
	tenant("POST /menu/items", "menu.manage", "menu", s.saveItem)
	tenant("PUT /menu/items/{id}", "menu.manage", "menu", s.saveItem)
	tenant("PATCH /menu/items/{id}", "menu.manage", "menu", s.setItemFlags)
	tenant("DELETE /menu/items/{id}", "menu.manage", "menu", s.deleteItem)
	tenant("POST /menu/items/reorder", "menu.manage", "menu", s.reorderItems)
	tenant("POST /menu/ai/read", "menu.manage", "menu", s.aiReadMenu)
	tenant("POST /menu/ai/import", "menu.manage", "menu", s.aiImport)
	tenant("POST /menu/ai/describe", "menu.manage", "menu", s.aiDescribe)
	tenant("GET /menu/library", "menu.manage", "menu", s.librarySearch)
	tenant("POST /menu/library/use", "menu.manage", "menu", s.libraryUse)
	tenant("POST /menu/library/match", "menu.manage", "menu", s.libraryMatch)
	tenant("POST /menu/library/apply", "menu.manage", "menu", s.libraryApply)
	tenant("POST /menu/groups", "menu.manage", "menu", s.saveGroup)
	tenant("PUT /menu/groups/{id}", "menu.manage", "menu", s.saveGroup)
	tenant("GET /menu/items/{id}/branches", "menu.manage", "menu", s.getItemBranches)
	tenant("PUT /menu/items/{id}/branches", "menu.manage", "menu", s.putItemBranches)
	tenant("POST /menu/items/{id}/sold-out", "menu.manage|kitchen.view|orders.manage|pos.use", "menu", s.setSoldOut)
	tenant("GET /coupons", "settings.manage|reports.view", opsFeature, s.listCoupons)
	tenant("POST /coupons", "settings.manage", opsFeature, s.saveCoupon)
	tenant("PUT /coupons/{id}", "settings.manage", opsFeature, s.saveCoupon)
	tenant("DELETE /coupons/{id}", "settings.manage", opsFeature, s.deleteCoupon)
	tenant("POST /orders/{id}/coupon", "payments.take|orders.manage", opsFeature, s.setOrderCoupon)
	tenant("POST /orders/{id}/complimentary", "orders.cancel", opsFeature, s.setComplimentary)
	tenant("POST /orders/{id}/covers", "orders.manage|pos.use", opsFeature, s.setCovers)
	tenant("POST /orders/{id}/move", "orders.manage|pos.use", opsFeature, s.moveOrder)
	tenant("POST /orders/{id}/merge", "orders.manage|pos.use", opsFeature, s.mergeOrders)
	tenant("POST /orders/{id}/split", "orders.manage|pos.use", opsFeature, s.splitOrder)
	tenant("GET /day-close", "orders.manage", opsFeature, s.getDayClose)
	tenant("POST /day-close", "orders.manage", opsFeature, s.postDayClose)
	tenant("GET /sold-out", "menu.manage|kitchen.view|orders.manage|pos.use", "menu", s.soldOutBoard)
	tenant("DELETE /menu/groups/{id}", "menu.manage", "menu", s.deleteGroup)

	tenant("GET /tables", "", "tables|qr_ordering", s.listTables)
	tenant("POST /areas", "tables.manage", "tables|qr_ordering", s.createArea)
	tenant("PATCH /areas/{id}", "tables.manage", "tables|qr_ordering", s.updateArea)
	tenant("DELETE /areas/{id}", "tables.manage", "tables|qr_ordering", s.deleteArea)
	tenant("POST /tables", "tables.manage", "tables|qr_ordering", s.createTables)
	tenant("PATCH /tables/{id}", "tables.manage", "tables|qr_ordering", s.updateTable)
	tenant("DELETE /tables/{id}", "tables.manage", "tables|qr_ordering", s.deleteTable)
	tenant("POST /tables/{id}/qr", "tables.manage", "tables|qr_ordering", s.newQR)

	tenant("GET /menu-look", "settings.manage", "qr_menu|qr_ordering", s.getMenuLook)
	tenant("PUT /menu-look", "settings.manage", "qr_menu|qr_ordering", s.putMenuLook)
	tenant("GET /standees", "settings.manage", "qr_menu|qr_ordering", s.restaurantStandees)
	tenant("GET /standee-orders", "settings.manage", "qr_menu|qr_ordering", s.listStandeeOrders)
	tenant("POST /standee-orders", "settings.manage", "qr_menu|qr_ordering", s.createStandeeOrder)
	tenant("POST /standee-orders/{id}/cancel", "settings.manage", "qr_menu|qr_ordering", s.cancelStandeeOrder)
	tenant("POST /qr-links", "settings.manage|tables.manage|reservations.manage", "qr_menu|qr_ordering|tables", s.qrLinks)
	tenant("GET /ordering", "settings.manage", "qr_ordering", s.getOrdering)
	tenant("PUT /ordering", "settings.manage", "qr_ordering", s.putOrdering)

	tenant("GET /orders", "orders.view", opsFeature, s.listOrders)
	tenant("POST /orders/{id}/status", "orders.manage", opsFeature, s.setOrderStatus)
	tenant("POST /orders/{id}/paid", "payments.take", opsFeature, s.markPaid)
	tenant("POST /orders/{id}/payments", "payments.take", opsFeature, s.addPayment)
	tenant("POST /order-payments/{id}/void", "cash.manage", opsFeature, s.voidPayment)
	tenant("POST /orders/{id}/refund", "cash.manage", opsFeature, s.refund)
	tenant("POST /orders/{id}/discount", "discounts.give", opsFeature, s.setDiscount)
	tenant("POST /orders/{id}/gst", "payments.take", opsFeature, s.setOrderGST)
	tenant("GET /gst", "settings.manage", opsFeature, s.getGST)
	tenant("PUT /gst", "settings.manage", opsFeature, s.putGST)
	tenant("GET /accounting", "reports.view", "accounting_export", s.getAccounting)
	tenant("PUT /accounting", "settings.manage", "accounting_export", s.putAccounting)
	tenant("GET /accounting/gstr1", "reports.view", "accounting_export", s.gstr1Summary)
	tenant("GET /accounting/gstr1/export", "reports.view", "accounting_export", s.gstr1Export)
	tenant("GET /accounting/tally", "reports.view", "accounting_export", s.tallyExport)
	tenant("POST /orders/{id}/bill", "payments.take|orders.view", opsFeature, s.printBill)
	tenant("POST /waiter-requests/{id}/done", "orders.view", opsFeature, s.resolveRequest)
	tenant("GET /events", "orders.view|kitchen.view|pos.use", opsFeature, s.events)
	tenant("GET /orders/{id}", "orders.view|pos.use", opsFeature, s.getOrder)
	tenant("POST /orders/{id}/items", "orders.manage|pos.use", opsFeature, s.addItems)
	tenant("POST /order-items/{id}/void", "orders.manage", opsFeature, s.voidItem)

	// Phase 2: POS, kitchen tickets, kitchen display
	tenant("GET /pos", "pos.use", "pos", s.posBootstrap)
	tenant("POST /pos/orders", "pos.use", "pos", s.posCreateOrder)
	// The captain (waiter) app on a phone: the same floor and menu, for staff who take orders at the table.
	tenant("GET /captain", "orders.manage|pos.use", "pos", s.posBootstrap)
	tenant("POST /captain/orders", "orders.manage|pos.use", "pos", s.captainCreateOrder)
	tenant("GET /kitchen", "kitchen.view", "kitchen_display", s.kitchen)
	tenant("POST /kots/{id}/status", "kitchen.view", "kot|kitchen_display", s.setKotStatus)
	tenant("GET /kots/{id}", "kitchen.view|pos.use|orders.view", "kot", s.getKot)
	tenant("POST /kots/{id}/print", "kitchen.view|pos.use|orders.view", "kot", s.printKot)
	tenant("POST /orders/{id}/print", "payments.take|orders.view", opsFeature, s.printOrderBill)

	// Printing: settings for agents and printers, and the agent's own long poll.
	tenant("GET /printing", "settings.manage", opsFeature, s.getPrinting)
	tenant("POST /print-agents", "settings.manage", opsFeature, s.createPrintAgent)
	tenant("DELETE /print-agents/{id}", "settings.manage", opsFeature, s.deletePrintAgent)
	tenant("POST /printers", "settings.manage", opsFeature, s.savePrinter)
	tenant("PUT /printers/{id}", "settings.manage", opsFeature, s.savePrinter)
	tenant("DELETE /printers/{id}", "settings.manage", opsFeature, s.deletePrinter)
	tenant("POST /printers/{id}/test", "settings.manage", opsFeature, s.testPrinter)
	tenant("GET /kot-style", "settings.manage", opsFeature, s.getKotStyle)
	tenant("PUT /kot-style", "settings.manage", opsFeature, s.putKotStyle)
	tenant("GET /bill-style", "settings.manage", opsFeature, s.getBillStyle)
	tenant("PUT /bill-style", "settings.manage", opsFeature, s.putBillStyle)
	h("GET /agent/jobs", s.requireAgent(s.agentJobs))
	h("POST /agent/jobs/{id}", s.requireAgent(s.agentDone))
	h("POST /agent/printers", s.requireAgent(s.agentFound))
	m.HandleFunc("GET /downloads/print-agent/{file}", s.downloadAgent)

	// Restrodine for Windows: a computer is registered by a manager, then syncs with its own token.
	tenant("POST /desktop/devices", "settings.manage", opsFeature, s.registerDesktop)
	tenant("GET /desktop/devices", "settings.manage", opsFeature, s.listDesktops)
	tenant("DELETE /desktop/devices/{id}", "settings.manage", opsFeature, s.revokeDesktop)
	h("GET /desktop/snapshot", s.requireDesktop(s.desktopSnapshot))
	h("GET /desktop/live", s.requireDesktop(s.desktopLive))
	h("POST /desktop/fetch", s.requireDesktop(s.desktopFetch))
	h("POST /desktop/push", s.requireDesktop(s.desktopPush))
	h("POST /desktop/print-agent", s.requireDesktop(s.desktopHealPrinting))

	// Phase 3: taxes, register, expenses
	tenant("GET /billing-settings", "settings.manage", opsFeature, s.getBillingSettings)
	tenant("PUT /billing-settings", "settings.manage", opsFeature, s.putBillingSettings)
	tenant("POST /tax-groups", "settings.manage", opsFeature, s.createTaxGroup)
	tenant("PATCH /tax-groups/{id}", "settings.manage", opsFeature, s.updateTaxGroup)
	tenant("DELETE /tax-groups/{id}", "settings.manage", opsFeature, s.deleteTaxGroup)
	tenant("POST /tax-groups/{id}/default", "settings.manage", opsFeature, s.defaultTaxGroup)
	tenant("GET /register", "cash.manage", "cash_register", s.getRegister)
	tenant("POST /register/open", "cash.manage", "cash_register", s.openRegister)
	tenant("POST /register/{id}/movements", "cash.manage", "cash_register", s.addMovement)
	tenant("POST /register/{id}/close", "cash.manage", "cash_register", s.closeRegister)
	tenant("GET /register/{id}", "cash.manage|reports.view", "cash_register", s.getZ)
	tenant("GET /expenses", "expenses.manage", "expenses", s.listExpenses)
	tenant("POST /expenses", "expenses.manage", "expenses", s.createExpense)
	tenant("DELETE /expenses/{id}", "expenses.manage", "expenses", s.deleteExpense)
	tenant("POST /expense-categories", "expenses.manage", "expenses", s.createExpenseCategory)

	// Phase 4: customers, reservations, delivery, customer display
	tenant("GET /customers", "customers.view", "customers", s.listCustomers)
	tenant("GET /customers/lookup", "customers.view|pos.use|delivery.manage|reservations.manage", "", s.lookupCustomer)
	tenant("GET /customers/export", "customers.manage", "customers", s.exportCustomers)
	tenant("GET /customers/{id}", "customers.view", "customers", s.getCustomer)
	tenant("POST /customers", "customers.manage", "customers", s.saveCustomer)
	tenant("PATCH /customers/{id}", "customers.manage", "customers", s.saveCustomer)
	tenant("POST /customers/{id}/erase", "customers.manage", "customers", s.eraseCustomer)
	tenant("POST /orders/{id}/customer", "orders.manage|pos.use", opsFeature, s.setOrderCustomer)
	tenant("GET /reservations", "reservations.manage", "reservations", s.listReservations)
	tenant("POST /reservations", "reservations.manage", "reservations", s.createReservation)
	tenant("PATCH /reservations/{id}", "reservations.manage", "reservations", s.updateReservation)
	tenant("POST /reservations/{id}/status", "reservations.manage", "reservations", s.setReservationStatus)
	tenant("GET /reservation-settings", "reservations.manage", "reservations", s.getResSettings)
	tenant("PUT /reservation-settings", "settings.manage", "reservations", s.putResSettings)
	tenant("GET /deliveries", "delivery.manage", "delivery", s.deliveryBoard)
	tenant("POST /orders/{id}/delivery", "delivery.manage", "delivery", s.setDelivery)
	tenant("GET /drivers", "delivery.manage", "delivery", s.listDrivers)
	tenant("POST /drivers", "delivery.manage", "delivery", s.saveDriver)
	tenant("PATCH /drivers/{id}", "delivery.manage", "delivery", s.saveDriver)
	tenant("GET /delivery-settings", "delivery.manage", "delivery", s.getDeliverySettings)
	tenant("PUT /delivery-settings", "settings.manage", "delivery", s.putDeliverySettings)
	tenant("GET /display", "pos.use", "customer_display", s.getDisplay)
	tenant("POST /display", "pos.use", "customer_display", s.setDisplay)

	// Phase 5: reports
	// Phase 6: kitchen stations
	tenant("GET /kitchen-stations", "menu.manage", "multi_kitchen", s.listStations)
	tenant("POST /kitchen-stations", "menu.manage", "multi_kitchen", s.saveStation)
	tenant("PATCH /kitchen-stations/{id}", "menu.manage", "multi_kitchen", s.saveStation)
	tenant("DELETE /kitchen-stations/{id}", "menu.manage", "multi_kitchen", s.deleteStation)
	tenant("PUT /kitchen-stations/routing", "menu.manage", "multi_kitchen", s.setRouting)

	// Phase 6: inventory and recipes
	tenant("GET /inventory", "inventory.view", "inventory", s.listStock)
	tenant("POST /inventory/items", "inventory.manage", "inventory", s.saveStock)
	tenant("PATCH /inventory/items/{id}", "inventory.manage", "inventory", s.saveStock)
	tenant("GET /inventory/items/{id}", "inventory.view", "inventory", s.getStock)
	tenant("GET /inventory/movements", "inventory.view", "inventory", s.listMovements)
	tenant("POST /inventory/movements", "inventory.manage", "inventory", s.recordStock)
	tenant("GET /inventory/usage", "inventory.view", "inventory", s.stockUsage)
	tenant("GET /inventory/recipes", "inventory.view", "inventory", s.recipeCosts)
	tenant("GET /menu/items/{id}/recipe", "inventory.view", "inventory", s.getRecipe)
	tenant("PUT /menu/items/{id}/recipe", "menu.manage", "inventory", s.saveRecipe)

	// Phase 6: POS terminals
	tenant("GET /terminals", "pos.use|cash.manage|settings.manage", "multi_pos", s.listTerminals)
	tenant("POST /terminals", "settings.manage", "multi_pos", s.saveTerminal)
	tenant("PATCH /terminals/{id}", "settings.manage", "multi_pos", s.saveTerminal)

	// Phase 6: SMS and WhatsApp messages to guests
	tenant("GET /messaging", "settings.manage", "sms|whatsapp", s.getMessaging)
	tenant("PUT /messaging", "settings.manage", "sms|whatsapp", s.putMessaging)
	tenant("POST /messaging/test", "settings.manage", "sms|whatsapp", s.testMessage)

	// Phase 6: custom domains
	tenant("GET /domain", "settings.manage", "custom_domain", s.getDomain)
	tenant("POST /domain", "settings.manage", "custom_domain", s.addDomain)
	tenant("POST /domain/check", "settings.manage", "custom_domain", s.checkDomain)
	tenant("DELETE /domain", "settings.manage", "custom_domain", s.removeDomain)

	// Integrations: card machines and auto-confirming UPI QR, on the restaurant's own Pine Labs / Razorpay account
	tenant("GET /payment-devices", "settings.manage", opsFeature, s.listPaymentDevices)
	tenant("POST /payment-devices", "settings.manage", opsFeature, s.savePaymentDevice)
	tenant("PATCH /payment-devices/{id}", "settings.manage", opsFeature, s.savePaymentDevice)
	tenant("DELETE /payment-devices/{id}", "settings.manage", opsFeature, s.deletePaymentDevice)
	tenant("GET /orders/{id}/payment-devices", "payments.take", opsFeature, s.orderPaymentDevices)
	tenant("POST /orders/{id}/device-payments", "payments.take", opsFeature, s.startDevicePayment)
	tenant("GET /device-payments/{id}", "payments.take", opsFeature, s.getDevicePayment)
	tenant("POST /device-payments/{id}/cancel", "payments.take", opsFeature, s.cancelDevicePayment)
	if !s.Cfg.Production() {
		tenant("POST /device-payments/{id}/simulate", "payments.take", opsFeature, s.simulateDevicePayment)
	}

	// Phase 6: self-order kiosks
	tenant("GET /kiosks", "settings.manage", "kiosk", s.listKiosks)
	tenant("POST /kiosks", "settings.manage", "kiosk", s.saveKiosk)
	tenant("PATCH /kiosks/{id}", "settings.manage", "kiosk", s.saveKiosk)
	tenant("POST /kiosks/{id}/reset", "settings.manage", "kiosk", s.resetKiosk)
	tenant("DELETE /kiosks/{id}", "settings.manage", "kiosk", s.deleteKiosk)

	// Phase 6: loyalty
	tenant("GET /loyalty", "customers.view", "loyalty", s.getLoyalty)
	tenant("PUT /loyalty", "settings.manage", "loyalty", s.putLoyalty)
	tenant("GET /customers/{id}/points", "customers.view", "loyalty", s.customerPoints)
	tenant("POST /customers/{id}/points", "customers.manage", "loyalty", s.adjustPoints)

	// Phase 7: API keys and webhooks
	tenant("GET /developer", "api.manage", "api", s.getDeveloper)
	tenant("POST /developer/keys", "api.manage", "api", s.createAPIKey)
	tenant("DELETE /developer/keys/{id}", "api.manage", "api", s.revokeAPIKey)
	tenant("POST /developer/webhooks", "api.manage", "api", s.createWebhook)
	tenant("PATCH /developer/webhooks/{id}", "api.manage", "api", s.updateWebhook)
	tenant("DELETE /developer/webhooks/{id}", "api.manage", "api", s.deleteWebhook)
	tenant("POST /developer/webhooks/{id}/secret", "api.manage", "api", s.rollWebhookSecret)
	tenant("POST /developer/webhooks/{id}/test", "api.manage", "api", s.testWebhook)
	tenant("GET /developer/webhooks/{id}/deliveries", "api.manage", "api", s.listDeliveries)
	tenant("POST /developer/deliveries/{id}/retry", "api.manage", "api", s.retryDelivery)

	// The REST API for the restaurant's own systems: an API key instead of a session.
	// v1(pattern, scope, perm, feature, handler). Handlers are the same ones the app uses.
	v1 := func(pattern, scope, perm, feature string, fn handler) {
		h(pattern, s.requireAPIKey(scope, perm, feature, fn))
	}
	v1("GET /v1/branches", "orders:read", "", "", s.listBranches)
	v1("GET /v1/menu", "menu:read", "menu.view", "menu", s.getMenu)
	v1("PATCH /v1/menu/items/{id}", "menu:write", "menu.manage", "menu", s.setItemFlags)
	v1("GET /v1/orders", "orders:read", "orders.view", "", s.listOrders)
	v1("GET /v1/orders/{id}", "orders:read", "orders.view", "", s.getOrder)
	v1("POST /v1/orders", "orders:write", "pos.use", "pos", s.posCreateOrder)
	v1("POST /v1/orders/{id}/status", "orders:write", "orders.manage", "", s.setOrderStatus)
	v1("GET /v1/customers", "customers:read", "customers.view", "customers", s.listCustomers)
	v1("GET /v1/customers/{id}", "customers:read", "customers.view", "customers", s.getCustomer)
	v1("GET /v1/reservations", "reservations:read", "reservations.manage", "reservations", s.listReservations)
	v1("POST /v1/reservations", "reservations:write", "reservations.manage", "reservations", s.createReservation)
	v1("PATCH /v1/reservations/{id}", "reservations:write", "reservations.manage", "reservations", s.updateReservation)
	v1("POST /v1/reservations/{id}/status", "reservations:write", "reservations.manage", "reservations", s.setReservationStatus)
	v1("GET /v1/reports/summary", "reports:read", "reports.view", "reports", s.reportSummary)
	v1("GET /v1/inventory", "inventory:read", "inventory.view", "inventory", s.listStock)

	// Guest experience: feedback, waitlist, dish suggestions
	tenant("GET /feedback", "customers.view|reports.view", "feedback", s.listFeedback)
	tenant("PUT /feedback-settings", "settings.manage", "feedback", s.putFeedbackSettings)
	tenant("POST /feedback/{id}/resolve", "customers.manage|reports.view", "feedback", s.resolveFeedback)
	tenant("GET /waitlist", "reservations.manage|pos.use", "waitlist", s.listWaitlist)
	tenant("POST /waitlist", "reservations.manage|pos.use", "waitlist", s.addToWaitlist)
	tenant("POST /waitlist/{id}/status", "reservations.manage|pos.use", "waitlist", s.setWaitStatus)
	tenant("PUT /waitlist-settings", "settings.manage", "waitlist", s.putWaitlistSettings)
	tenant("GET /menu/pairings", "menu.view", "upsell", s.getPairings)
	tenant("PUT /menu/items/{id}/pairings", "menu.manage", "upsell", s.putPairings)
	tenant("PUT /menu/upsell", "menu.manage", "upsell", s.putUpsell)

	tenant("GET /dashboard", "", "", s.dashboard)
	tenant("GET /owner", "reports.view", "reports", s.owner)
	tenant("GET /reports/summary", "reports.view", "reports", s.reportSummary)
	tenant("GET /reports/export", "reports.view", "report_export", s.exportReport)

	// Guests (no sign-in)
	h("GET /public/r/{slug}", s.guestMenu)
	h("GET /public/q/{code}", s.publicStandee)

	// Restrodine's sales team: set up restaurants and link standees, from a phone at the restaurant.
	sales := func(pattern string, fn handler) { h(pattern, s.requireSales(fn)) }
	sales("GET /sales/me", s.salesMe)
	sales("GET /sales/codes/{code}", s.salesGetCode)
	sales("POST /sales/codes/{code}/link", s.salesLink)
	sales("POST /sales/codes/{code}/unlink", s.salesUnlink)
	sales("GET /sales/restaurants", s.salesRestaurants)
	sales("POST /sales/restaurants", s.salesCreateRestaurant)
	sales("GET /sales/restaurants/{id}/tables", s.salesTables)
	h("POST /public/r/{slug}/orders", s.placeOrder)
	h("POST /public/r/{slug}/quote", s.guestQuote)
	m.HandleFunc("GET /public/dish-library/{path...}", s.serveLibraryImage)
	h("POST /public/r/{slug}/waiter", s.callWaiter)
	h("GET /public/domains/resolve", s.resolveDomain)
	h("GET /public/domains/allowed", s.domainAllowed)
	h("GET /public/kiosk/{token}", s.kioskMenu)
	h("POST /public/kiosk/{token}/quote", s.guestQuote)
	h("POST /public/kiosk/{token}/orders", s.placeOrder)
	h("GET /public/r/{slug}/book", s.publicBooking)
	h("POST /public/r/{slug}/book", s.publicBook)
	h("GET /public/bookings/{token}", s.publicBookingView)
	h("POST /public/bookings/{token}/cancel", s.publicBookingCancel)
	h("GET /public/orders/{token}", s.guestOrderView)
	h("GET /public/orders/{token}/bill.pdf", s.guestBillPDF)
	h("GET /public/sample-bill.pdf", s.sampleBillPDF)
	h("GET /public/sample-report.pdf", s.sampleReportPDF)
	h("GET /public/reports/{token}", s.publicReportPDF)
	h("POST /public/orders/{token}/pay", s.guestPay)
	h("POST /public/orders/{token}/razorpay", s.guestRazorpayVerify)
	h("POST /public/orders/{token}/simulate", s.guestSimulate)
	h("POST /public/orders/{token}/feedback", s.guestFeedback)
	h("POST /public/orders/{token}/feedback/google", s.guestFeedbackGoogle)
	h("GET /public/wait/{token}", s.publicWait)
	h("POST /public/wait/{token}/cancel", s.publicWaitCancel)
	h("GET /public/r/{slug}/waitlist", s.publicJoinInfo)
	h("POST /public/r/{slug}/waitlist", s.publicJoin)

	// Platform admin
	admin("GET /admin/overview", s.adminOverview)
	admin("GET /admin/restaurants", s.adminListRestaurants)
	admin("POST /admin/restaurants", s.adminCreateRestaurant)
	admin("GET /admin/restaurants/{id}", s.adminGetRestaurant)
	// Setting up a restaurant's menu for it before handing the account over.
	admin("POST /admin/restaurants/{id}/menu/read", s.adminAsOwner(s.aiReadMenu))
	admin("POST /admin/restaurants/{id}/menu/import", s.adminAsOwner(s.aiImport))
	admin("PATCH /admin/restaurants/{id}", s.adminUpdateRestaurant)
	admin("POST /admin/restaurants/{id}/payments", s.adminRecordPayment)
	admin("GET /admin/standee-orders", s.adminListStandeeOrders)
	admin("GET /admin/standee-orders/{id}", s.adminGetStandeeOrder)
	admin("PATCH /admin/standee-orders/{id}", s.adminUpdateStandeeOrder)
	admin("GET /admin/standees", s.adminListBatches)
	admin("POST /admin/standees/batches", s.adminCreateBatch)
	admin("PUT /admin/standees/batches/{id}", s.adminUpdateBatch)
	admin("GET /admin/standees/batches/{id}/codes", s.adminBatchCodes)
	admin("GET /admin/standees/codes/{code}", s.adminFindCode)
	admin("POST /admin/standees/codes/{code}/link", s.adminLinkCode)
	admin("POST /admin/standees/codes/{code}/unlink", s.adminUnlinkCode)
	admin("POST /admin/standees/codes/{code}/disable", s.adminDisableCode)
	admin("POST /admin/sales-team", s.adminAddSales)
	admin("DELETE /admin/sales-team/{id}", s.adminRemoveSales)
	admin("GET /admin/plans", s.adminListPlans)
	admin("POST /admin/plans", s.adminSavePlan)
	admin("PUT /admin/plans/{id}", s.adminSavePlan)
	admin("POST /admin/plans/{id}/{action}", s.adminArchivePlan)
	admin("GET /admin/payments", s.adminListPayments)
	admin("GET /admin/settings", s.adminGetSettings)
	admin("PUT /admin/settings", s.adminPutSettings)
	admin("GET /admin/whatsapp", s.adminGetWhatsApp)
	admin("PUT /admin/whatsapp", s.adminPutWhatsApp)
	admin("POST /admin/whatsapp/check", s.adminCheckWhatsApp)
	admin("POST /admin/whatsapp/templates/{name}/submit", s.adminSubmitTemplate)
	admin("POST /admin/whatsapp/test", s.adminTestWhatsApp)

	h("/", func(w http.ResponseWriter, r *http.Request) error { return notFound("That endpoint") })
	return securityHeaders(m)
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		next.ServeHTTP(w, r)
	})
}
