package net.restrodine.app

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager

/** Receipt printers on the phone's or tablet's USB port (through an OTG cable). */
class UsbPrinters(private val ctx: Context) {
    private val usb get() = ctx.getSystemService(UsbManager::class.java)

    private fun ids(d: UsbDevice) = "%04x:%04x".format(d.vendorId, d.productId)

    private fun printerInterface(d: UsbDevice): Pair<UsbInterface, UsbEndpoint>? {
        val candidates = (0 until d.interfaceCount).map { d.getInterface(it) }
            .sortedByDescending { it.interfaceClass == UsbConstants.USB_CLASS_PRINTER }
        for (itf in candidates) {
            if (itf.interfaceClass != UsbConstants.USB_CLASS_PRINTER && itf.interfaceClass != UsbConstants.USB_CLASS_VENDOR_SPEC) continue
            for (e in 0 until itf.endpointCount) {
                val ep = itf.getEndpoint(e)
                if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK && ep.direction == UsbConstants.USB_DIR_OUT) return itf to ep
            }
        }
        return null
    }

    fun attached(): List<FoundPrinter> = usb?.deviceList?.values?.filter { printerInterface(it) != null }?.map {
        FoundPrinter("usb:${ids(it)}", it.productName ?: it.manufacturerName ?: "USB printer", "usb")
    } ?: emptyList()

    fun print(want: String, data: ByteArray) {
        val m = usb ?: throw PrintException("This phone has no USB host support.")
        val device = m.deviceList.values.firstOrNull { ids(it) == want.lowercase() }
            ?: throw PrintException("The USB printer isn't plugged in. Check the OTG cable.")
        if (!m.hasPermission(device)) {
            val pi = PendingIntent.getBroadcast(ctx, 0, Intent("net.restrodine.app.USB_PERMISSION").setPackage(ctx.packageName), PendingIntent.FLAG_IMMUTABLE)
            m.requestPermission(device, pi)
            throw PrintException("Allow Restrodine to use the USB printer: tap OK on the phone, then print again.")
        }
        val (itf, ep) = printerInterface(device) ?: throw PrintException("This USB device isn't a printer Restrodine can use.")
        synchronized(this) {
            val conn = m.openDevice(device) ?: throw PrintException("Couldn't open the USB printer.")
            try {
                if (!conn.claimInterface(itf, true)) throw PrintException("The USB printer is busy.")
                var i = 0
                while (i < data.size) {
                    val n = minOf(16384, data.size - i)
                    val sent = conn.bulkTransfer(ep, data.copyOfRange(i, i + n), n, 10_000)
                    if (sent < 0) throw PrintException("The USB printer stopped answering.")
                    i += sent
                }
                conn.releaseInterface(itf)
            } finally {
                conn.close()
            }
        }
    }
}
