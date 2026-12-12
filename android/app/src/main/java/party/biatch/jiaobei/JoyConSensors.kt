package party.biatch.jiaobei

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.input.InputManager
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.os.VibrationEffect
import android.view.InputDevice
import org.json.JSONArray
import org.json.JSONObject

/**
 * Reads the IMU of Switch 1 Joy-Cons through Android's input-device sensors
 * (the kernel hid-nintendo driver exposes them; Android 12+ maps them to
 * InputDevice.getSensorManager()).
 *
 * Every [FLUSH_MS] the samples collected since the last flush are handed to
 * [emit] as a JavaScript statement for the WebView:
 *   JoyConNativeEvents.onBatch({now, pads: [{id, acc, gyro, s: [[tNs, ax, ay, az, gx, gy, gz], ...]}]})
 *   JoyConNativeEvents.onPads([{id, side, name, accMaxRange, gyroMaxRange, hasRumble}, ...])
 * Values are passed through unscaled; the page works out the units from maxRange.
 * All sensor state lives on one background thread.
 */
class JoyConSensors(context: Context, private val emit: (String) -> Unit) : InputManager.InputDeviceListener {
    private val inputManager = context.getSystemService(InputManager::class.java)
    private val thread = HandlerThread("joycon-sensors").apply { start() }
    private val handler = Handler(thread.looper)
    private val pads = LinkedHashMap<Int, Pad>()
    private var running = false

    @Volatile
    var padsJson: String = "[]"
        private set

    init {
        inputManager.registerInputDeviceListener(this, handler)
        handler.post { rescan() }
    }

    fun start() = handler.post {
        running = true
        rescan()
        pads.values.forEach { it.register() }
        handler.removeCallbacks(flush)
        handler.post(flush)
    }

    fun stop() = handler.post {
        running = false
        handler.removeCallbacks(flush)
        pads.values.forEach { it.unregister() }
    }

    fun release() {
        inputManager.unregisterInputDeviceListener(this)
        handler.post {
            running = false
            handler.removeCallbacks(flush)
            pads.values.forEach { it.unregister() }
            pads.clear()
            thread.quitSafely()
        }
    }

    /** Called from the JavaScript bridge thread. */
    fun rumble(deviceId: Int, ms: Int): Boolean {
        val device = InputDevice.getDevice(deviceId) ?: return false
        val vibrators = device.vibratorManager
        if (vibrators.vibratorIds.isEmpty()) return false
        val effect = VibrationEffect.createOneShot(ms.coerceIn(10, 1000).toLong(), VibrationEffect.DEFAULT_AMPLITUDE)
        vibrators.vibratorIds.forEach { vibrators.getVibrator(it).vibrate(effect) }
        return true
    }

    override fun onInputDeviceAdded(deviceId: Int) = rescan()
    override fun onInputDeviceRemoved(deviceId: Int) = rescan()
    override fun onInputDeviceChanged(deviceId: Int) = rescan()

    private fun rescan() {
        val found = inputManager.inputDeviceIds.toList()
            .mapNotNull { InputDevice.getDevice(it) }
            .filter { it.vendorId == NINTENDO_VID && it.productId in SIDES }
            .filter { it.sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) != null }
        val foundIds = found.map { it.id }.toSet()
        pads.keys.filter { it !in foundIds }.forEach { pads.remove(it)?.unregister() }
        for (device in found) {
            if (device.id !in pads) {
                val pad = Pad(device)
                pads[device.id] = pad
                if (running) pad.register()
            }
        }
        val list = JSONArray()
        pads.values.forEach { list.put(it.describe()) }
        val json = list.toString()
        if (json != padsJson) {
            padsJson = json
            emit("window.JoyConNativeEvents&&JoyConNativeEvents.onPads($json)")
        }
    }

    private val flush = object : Runnable {
        override fun run() {
            if (!running) return
            val out = StringBuilder()
            for (pad in pads.values) {
                if (pad.pending == 0) continue
                if (out.isNotEmpty()) out.append(',')
                out.append("{\"id\":").append(pad.id)
                    .append(",\"acc\":").append(pad.accEvents)
                    .append(",\"gyro\":").append(pad.gyroEvents)
                    .append(",\"s\":[").append(pad.buffer).append("]}")
                pad.buffer.setLength(0)
                pad.pending = 0
            }
            if (out.isNotEmpty()) {
                emit(
                    "window.JoyConNativeEvents&&JoyConNativeEvents.onBatch({\"now\":" +
                        SystemClock.elapsedRealtimeNanos() + ",\"pads\":[" + out + "]})",
                )
            }
            handler.postDelayed(this, FLUSH_MS)
        }
    }

    private inner class Pad(device: InputDevice) : SensorEventListener {
        val id = device.id
        private val side = SIDES.getValue(device.productId)
        private val name = device.name
        private val sensors = device.sensorManager
        private val acc: Sensor? = sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        private val gyro: Sensor? = sensors.getDefaultSensor(Sensor.TYPE_GYROSCOPE)
        private val hasRumble = device.vibratorManager.vibratorIds.isNotEmpty()
        private val lastAcc = FloatArray(3)
        private var hasAcc = false
        private var registered = false

        val buffer = StringBuilder()
        var pending = 0
        var accEvents = 0L
        var gyroEvents = 0L

        fun describe(): JSONObject = JSONObject()
            .put("id", id)
            .put("side", side)
            .put("name", name)
            .put("accName", acc?.name)
            .put("accMaxRange", acc?.maximumRange?.toDouble() ?: 0.0)
            .put("gyroName", gyro?.name)
            .put("gyroMaxRange", gyro?.maximumRange?.toDouble() ?: 0.0)
            .put("hasRumble", hasRumble)

        fun register() {
            if (registered) return
            acc?.let { sensors.registerListener(this, it, SensorManager.SENSOR_DELAY_FASTEST, handler) }
            gyro?.let { sensors.registerListener(this, it, SensorManager.SENSOR_DELAY_FASTEST, handler) }
            registered = true
        }

        fun unregister() {
            if (!registered) return
            sensors.unregisterListener(this)
            registered = false
        }

        // Accelerometer and gyroscope come from the same IMU frame as two events;
        // a sample is emitted on each gyro event together with the latest acceleration.
        override fun onSensorChanged(event: SensorEvent) {
            when (event.sensor.type) {
                Sensor.TYPE_ACCELEROMETER -> {
                    accEvents++
                    event.values.copyInto(lastAcc, 0, 0, 3)
                    hasAcc = true
                }
                Sensor.TYPE_GYROSCOPE -> {
                    gyroEvents++
                    if (!hasAcc) return
                    if (pending > 0) buffer.append(',')
                    val v = event.values
                    buffer.append('[').append(event.timestamp)
                        .append(',').append(lastAcc[0]).append(',').append(lastAcc[1]).append(',').append(lastAcc[2])
                        .append(',').append(v[0]).append(',').append(v[1]).append(',').append(v[2]).append(']')
                    pending++
                }
            }
        }

        override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit
    }

    companion object {
        private const val NINTENDO_VID = 0x057e
        private val SIDES = mapOf(0x2006 to "L", 0x2007 to "R")
        private const val FLUSH_MS = 16L
    }
}
