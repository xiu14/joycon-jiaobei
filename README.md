# Joy-Con 掷筊

用一对 Switch 1 Joy-Con 当筊杯，在手机上掷筊、看轨迹。

现在是 0.1.x 传感器测试版：先把两只 Joy-Con 的陀螺仪和加速度计读稳、录下真实的扔掷数据，再做掷筊玩法和 3D 轨迹。

## 结构

- `web/`：页面（掷筊界面和传感器测试页）。App 把它打包进 assets；电脑浏览器里也能直接打开。
  - `web/lib/joycon.js`：Joy-Con HID 协议（浏览器 WebHID 用）
  - `web/probe.js`：传感器测试页，两种数据来源：App 里走 `window.JoyConNative`，浏览器里走 WebHID
  - `web/lib/fake-joycon.js`：模拟手柄，`probe.html?fake` 打开，没有硬件也能测页面
- `android/`：App 外壳。WebView 加载 `web/`，`JoyConSensors.kt` 读 Joy-Con 传感器传给页面，`UpdateManager.kt` 从 GitHub Release 检查更新
- `server/serve.py`：电脑浏览器调试用的本地服务器，收页面日志和录制
- `scripts/gha-build.sh`：GitHub Actions 构建 / 发布入口
- `tests/`：网页单测（`npm test`）

## 为什么是 App 而不是网页（12 月 12 日实测）

目标手机 OPPO Find X8：ColorOS 17 / Android 17，Chrome 158，内核 `CONFIG_HID_NINTENDO=y`。

- Chrome 158 有 `navigator.hid`，但 `requestDevice()` 不弹选择框，几毫秒内返回 0 个设备；把 appop `ACCESS_HID` 设成 `allow`、重启 Chrome 也一样（之后已改回 `default`）。这版 ColorOS 没有定义 `android.permission.ACCESS_HID`，也没有对应的 HID 系统服务，Chrome 用不了 Android 17 的 HID 接口。
- 系统输入层已经接好了 Joy-Con 的传感器：`dumpsys input` 里每只 Joy-Con 都有 `Sensor Input Mapper`，带 `GYROSCOPE`（maxRange 2299，单位是 °/s）和 `ACCELEROMETER`（maxRange 7，单位是 g）。App 用 `InputDevice.getSensorManager()` 读，不需要 root。
- 单位：`SensorInputMapper` 会把内核的 g、°/s 换算成 Android 标准的 m/s²、rad/s，但 `Sensor.maximumRange` 报的还是内核量程（7、2299）。0.1.0 按 maxRange 猜单位猜错了，0.1.1 起原生来源固定按 m/s²、rad/s 换算。
- 采样率：手机和 Joy-Con 之间的蓝牙每秒只有约 25 个报告（电脑上一般 60 多个），每个报告 3 个 IMU 采样，所以是每秒约 75 个采样；`getevent -lt /dev/input/event<N>` 能看到内核层的原始帧。hid-nintendo 把每个报告的 3 个采样均匀摊到和上一个报告之间的间隔上，没变化的数值内核不会重发，Android 照上一个值补一个事件，所以录制里会有一模一样的相邻采样。
- 时间戳：传感器事件的 timestamp 是按手柄的时钟算的，和 `elapsedRealtimeNanos` 对不上。页面按最小延迟把它对齐到 `performance.now()`，录制的 `sensorMs` 列保留原始值。
- 两只 Joy-Con 的 `hasRumble` 都是 false，Android 没有给它们暴露震动器，「震一下」按钮不会出现。

## App 和页面之间的接口

`window.JoyConNative`（Kotlin `MainActivity.Bridge`）：`pads()`、`log(msg)`、`appVersion()`、`checkUpdate()`、`openReleases()`、`rumble(id, ms)`、`saveRecording(json)`。

原生层调用页面的 `window.JoyConNativeEvents`：
- `onPads([{id, side, name, accMaxRange, gyroMaxRange, hasRumble}])`：手柄接入或断开
- `onBatch({now, pads: [{id, acc, gyro, s: [[tNs, ax, ay, az, gx, gy, gz], ...]}]})`：每 16 ms 一批；`now` 是 `elapsedRealtimeNanos`，`tNs` 是传感器时间戳（手柄时钟），数值是 m/s²、rad/s

## 拿 App 里的数据

- 页面日志进 logcat：`adb -s 127.0.0.1:15557 logcat -s JoyconJiaobei`
- 录制存在 `/sdcard/Android/data/party.biatch.jiaobei/files/recordings/rec-*.json`，用 `adb pull` 取。列含义见 `meta.columns`，单位见 `meta.units`（g、°/s），最后一列 `sensorMs` 是传感器原始时间戳
- WebView 开了远程调试，可以经 adb 用 DevTools 连上页面

## 构建和发布

本机不编译，全部在 GitHub Actions 上跑（公开仓库 `xiu14/joycon-jiaobei`，workflow `.github/workflows/joycon-build.yml`）。脚本把工作区快照强推到 `ci/joycon` 触发构建，做法见 `/root/workspace/GitHub-Actions构建.md`。

```bash
bash scripts/gha-build.sh                                   # 打 APK → artifacts/apk/
bash scripts/gha-build.sh gradle :app:lintRelease           # 只跑 Gradle 任务
bash scripts/gha-build.sh publish --changelog '更新说明'     # 发布到 GitHub Release
```

发布新版本：
1. 改 `android/version.properties`：versionCode 必须大于线上，versionName 跟着改；提交。
2. `bash scripts/gha-build.sh publish --changelog '...'`。workflow 先建草稿 Release `v<versionName>`，上传 `joycon-jiaobei-v<versionName>.apk` 和 `version.json`，再转正式并设为 latest。
3. App 启动时读 `releases/latest/download/version.json`，有新版就弹窗，下载后校验 sha256，再交给系统安装器。页面上的「检查更新」按钮可以手动查。

签名：专用密钥在 VPS 的 `~/.config/joycon-jiaobei/`（`release.keystore` 和 `signing.env`，权限 600，不进仓库），CI 从 Actions Secrets `JIAOBEI_KEYSTORE_B64` / `JIAOBEI_KEYSTORE_PASSWORD` / `JIAOBEI_KEY_ALIAS` / `JIAOBEI_KEY_PASSWORD` 读。证书 SHA-256 是 `539d8fe7ccc643fce246752a0a87efc8489f711a09e644041b24c65c682df9a0`，workflow 会核对。密钥丢了就没法覆盖安装，只能卸载重装。

装到 X8（第一次，或 Release 之外的测试包）：

```bash
adb -s 127.0.0.1:15557 push artifacts/apk/joycon-jiaobei-v*.apk /data/local/tmp/jiaobei.apk
adb -s 127.0.0.1:15557 shell pm install -r --user 0 /data/local/tmp/jiaobei.apk
adb -s 127.0.0.1:15557 shell rm /data/local/tmp/jiaobei.apk
```

## 在电脑浏览器里调页面

```bash
python3 server/serve.py        # 只监听 127.0.0.1:8787
```

打开 `http://127.0.0.1:8787/probe.html?fake` 用模拟手柄；电脑上的 Chrome 也能通过 WebHID 连真 Joy-Con。页面日志写到 `logs/probe.log`，录制存到 `recordings/`。
