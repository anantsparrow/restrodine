package net.restrodine.app

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Bluetooth receipt printers (the common 58 and 80 mm ESC/POS ones) over the serial port profile. Only
 * printers already paired in the phone's Bluetooth settings are used: no scanning, no location access.
 */
class BluetoothPrinters(private val ctx: Context) {
    private val spp: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    private val locks = ConcurrentHashMap<String, Any>()
    private val adapter get() = ctx.getSystemService(BluetoothManager::class.java)?.adapter

    private fun allowed() = Build.VERSION.SDK_INT < 31 ||
        ctx.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    fun paired(): List<FoundPrinter> {
        val a = adapter ?: return emptyList()
        if (!allowed() || !a.isEnabled) return emptyList()
        return a.bondedDevices.filter { d ->
            val major = d.bluetoothClass?.majorDeviceClass
            val name = (d.name ?: "").lowercase()
            // Printers say "imaging"; many cheap ones say nothing. Headphones, phones and cars are left out.
            major == BluetoothClass.Device.Major.IMAGING || major == BluetoothClass.Device.Major.UNCATEGORIZED ||
                listOf("print", "pos", "thermal", "rpp", "mpt", "mtp", "pt-", "58", "80").any { name.contains(it) }
        }.map { FoundPrinter("bt:${it.address.uppercase()}", it.name ?: "Bluetooth printer", "bluetooth") }
    }

    @SuppressLint("MissingPermission")
    fun print(mac: String, data: ByteArray) {
        val a = adapter ?: throw PrintException("This phone has no Bluetooth.")
        if (!allowed()) throw PrintException("Allow Restrodine to use Bluetooth (open the app and tap Allow) to print here.")
        if (!a.isEnabled) throw PrintException("Bluetooth is off on the phone. Turn it on to print.")
        val device = try { a.getRemoteDevice(mac) } catch (_: IllegalArgumentException) { throw PrintException("$mac isn't a Bluetooth address.") }
        synchronized(locks.getOrPut(mac) { Any() }) {
            a.cancelDiscovery()
            val socket = connect(device)
            try {
                val out = socket.outputStream
                // Small printers have small buffers: send in pieces, with a breath between them.
                var i = 0
                while (i < data.size) {
                    val n = minOf(512, data.size - i)
                    out.write(data, i, n)
                    out.flush()
                    i += n
                    Thread.sleep(15)
                }
                // Closing at once can cut the last lines: give the printer time to take them.
                Thread.sleep(300L + data.size / 40)
            } catch (e: IOException) {
                throw PrintException("Lost the Bluetooth printer while printing. Check it's on and close to the phone.")
            } finally {
                try { socket.close() } catch (_: IOException) {}
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun connect(device: android.bluetooth.BluetoothDevice): BluetoothSocket {
        try {
            return device.createRfcommSocketToServiceRecord(spp).also { it.connect() }
        } catch (first: IOException) {
            // Some printers only answer on channel 1, reached through the hidden method.
            try {
                val m = device.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType)
                return (m.invoke(device, 1) as BluetoothSocket).also { it.connect() }
            } catch (_: Exception) {
                throw PrintException("The Bluetooth printer ${device.name ?: device.address} didn't answer. Check it's on, charged and close to the phone.")
            }
        }
    }
}
