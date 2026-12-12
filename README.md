# Joy-Con 掷筊

用一对 Switch 1 Joy-Con 当筊杯，在手机网页上掷筊、看轨迹。

## 现在的阶段：传感器测试页

先确认手机 Chrome 能不能通过 WebHID 读到 Joy-Con 的陀螺仪和加速度计。

目标手机是 OPPO Find X8，已经确认的条件：Android 17（API 37），Chrome 158，内核开了 `CONFIG_HID_NINTENDO=y`。WebHID 在 Android 上从 Chrome 158 开始提供，需要 Android 17，系统里还要给 Chrome 开 HID 访问（appop `ACCESS_HID`）。

### 实测结论（12 月 12 日）：X8 上网页读不到

- Chrome 158 有 `navigator.hid`，但 `requestDevice()` 不弹选择框，几毫秒内返回 0 个设备；把 appop `ACCESS_HID` 设成 `allow`、重启 Chrome 后还是一样。
- 原因：这版 ColorOS 17 没有定义 `android.permission.ACCESS_HID`（`pm list permissions -f` 查不到），也没有对应的 HID 系统服务，Chrome 拿不到 Android 17 的 HID 接口。
- 系统输入层已经把 Joy-Con 的传感器接好了：`dumpsys input` 里两只 Joy-Con 都有 `Sensor Input Mapper`，带 `GYROSCOPE`（±2299 °/s）和 `ACCELEROMETER`。所以原生 App 可以用 `InputDevice.getSensorManager()` 读，下一步走这条路。

### 跑起来

```bash
python3 server/serve.py                                  # 只监听 127.0.0.1:8787
adb -s 127.0.0.1:15557 reverse tcp:8787 tcp:8787         # 手机的 localhost:8787 → 服务器
```

手机 Chrome 打开 `http://localhost:8787`。localhost 算安全上下文，不用 HTTPS。adb 隧道断过以后要重新执行 `adb reverse`。

- 页面日志同步写到 `logs/probe.log`
- 「停止并上传」的录制存到 `recordings/rec-*.json`，列含义见文件里的 `meta.columns`；IMU 是原始 int16，换算系数在 `meta.accGPerLsb` / `meta.gyroDpsPerLsb`

### 测试

```bash
npm test
```

## 文件

- `web/lib/joycon.js`：Joy-Con HID 协议（子命令、0x30/0x21 报告解析）
- `web/probe.html`、`web/probe.js`：测试页
- `server/serve.py`：开发用静态服务器，收日志和录制
