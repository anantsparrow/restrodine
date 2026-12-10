package net.restrodine.app

import android.content.Context
import android.util.Base64
import fi.iki.elonen.NanoHTTPD
import org.json.JSONArray
import org.json.JSONObject

/**
 * The print service the engine calls (RD_NATIVE_PRINT) for printers only Android can reach:
 *   GET  /printers  Bluetooth printers paired with the phone and printers on its USB port,
 *   POST /print     {"address": "bt:<MAC>" | "usb:<vendor>:<product>", "data": base64 ESC/POS}.
 * It listens on 127.0.0.1 only and asks for the key the app gave the engine, so other apps can't print.
 */
class PrintServer(private val ctx: Context, private val key: String) : NanoHTTPD("127.0.0.1", 0) {
    private val bluetooth = BluetoothPrinters(ctx)
    private val usb = UsbPrinters(ctx)

    override fun start() = super.start(SOCKET_READ_TIMEOUT, true)

    override fun serve(session: IHTTPSession): Response {
        if (session.headers["x-native-key"] != key) return json(Response.Status.FORBIDDEN, JSONObject().put("error", "forbidden"))
        return try {
            when {
                session.method == Method.GET && session.uri == "/printers" -> {
                    val list = JSONArray()
                    (bluetooth.paired() + usb.attached()).forEach { list.put(JSONObject().put("address", it.address).put("name", it.name).put("kind", it.kind)) }
                    newFixedLengthResponse(Response.Status.OK, "application/json", list.toString())
                }
                session.method == Method.POST && session.uri == "/print" -> {
                    val body = HashMap<String, String>()
                    session.parseBody(body)
                    val req = JSONObject(body["postData"] ?: "{}")
                    val address = req.getString("address")
                    val data = Base64.decode(req.getString("data"), Base64.DEFAULT)
                    when {
                        address.startsWith("bt:") -> bluetooth.print(address.removePrefix("bt:"), data)
                        address.startsWith("usb:") -> usb.print(address.removePrefix("usb:"), data)
                        else -> throw PrintException("This phone can't reach the printer at $address.")
                    }
                    json(Response.Status.OK, JSONObject().put("ok", true))
                }
                else -> json(Response.Status.NOT_FOUND, JSONObject().put("error", "not found"))
            }
        } catch (e: PrintException) {
            json(Response.Status.INTERNAL_ERROR, JSONObject().put("error", e.message))
        } catch (e: Exception) {
            json(Response.Status.INTERNAL_ERROR, JSONObject().put("error", "Printing failed: ${e.message ?: e.javaClass.simpleName}"))
        }
    }

    private fun json(status: Response.Status, o: JSONObject) = newFixedLengthResponse(status, "application/json", o.toString())
}

class PrintException(message: String) : Exception(message)

data class FoundPrinter(val address: String, val name: String, val kind: String)
