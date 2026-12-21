# 筊杯外壳（3D 打印，Joy-Con 封在里面）

一只 Switch 1 代 Joy-Con 对应一只筊杯。打印时平面朝下，打到一半暂停，把 Joy-Con 按键面朝下放进去，盖上垫板，再继续打，圆背就把它封在里面了，没有缝也没有盖子。平面这侧就是按键面那侧，App 本来就把「按键面朝上」算作平面朝上。

- **充电**：用「Joy-Con 一拖二直充线」。插头从筊杯底端尖角的缺口推进去，顺着滑轨套到 Joy-Con 上。
- **唤醒和配对**：直边上有两个 2 mm 针孔。离顶端近的对准 SL/SR，用来唤醒；另一个对准配对键。
- **左右手柄**：左右是镜像的两套文件。

## 生成

```bash
python3 -m venv hardware/.venv
hardware/.venv/bin/pip install cadquery
hardware/.venv/bin/python hardware/jiaobei_shell.py   # out/print/*.stl（打印方向）、out/preview/*.stl
hardware/.venv/bin/python hardware/section_svg.py     # out/section.svg 截面图
```

脚本会打印尺寸、暂停高度、估算重量，并检查最薄壁厚（不足 1.8 mm 会报错）。

**没有实测、要改的尺寸**都在 `jiaobei_shell.py` 开头：

- Joy-Con：用的是公开数据（102 × 35.9 × 13.9 mm）。摇杆区 `STICK_ZONE`、扳机区 `TRIGGER_ZONE` 都留了余量。
- 充电插头：`PLUG_W`、`PLUG_T`、`PLUG_LEN` 是照商品图估的，线到了量过再改。
- 针孔位置：`WAKE_FROM_TOP`、`SYNC_FROM_TOP` 是照商品图估的，距离从 Joy-Con 顶端量起。

预览：在项目根目录跑 `python3 -m http.server 8790 --bind 127.0.0.1`，打开 `http://127.0.0.1:8790/hardware/preview.html?view=pause`（另有 `flat-up`、`convex-up`、`port`、`straight` 视角）。

## 打印

材料用木质 PLA，0.6 mm 喷嘴最稳，0.4 mm 也能打但要慢一些。层高按 0.2 mm 设计。全程不用支撑。

1. **先打两个试装件**：
   - `test-outline-L.stl`：约 17 g。把 Joy-Con 按键面朝下放上去，看轮廓松紧。
   - `test-plug-L.stl`：约 31 g。底端那一截，放进 Joy-Con 后试充电插头能不能推到位。

   这两件里都有一条插头槽的薄筋，用尖嘴钳掰掉。
2. **配对**：封装之前，先把 Joy-Con 和手机配对好。
3. **正式打印**：`shell-L.stl` 和 `plate-L.stl` 一套，右手柄用 `-R` 的两个文件。垫板单独打，斜边朝下放。
4. **在 34.0 mm 处暂停**：切片软件里加「在该高度暂停」，脚本也会打印这个高度。
   - Cura：「Pause at height」
   - PrusaSlicer：「Add pause print」
   - Bambu Studio：「Add pause」
5. **暂停时依次做**：
   1. 掰掉插头槽里的薄筋。
   2. 把 Joy-Con 按键面朝下放进去，顶端（ZL/ZR 那头）朝远离插头槽的那一端。
   3. 盖上垫板，缺口那头对着扳机。
   4. 把热床降到 45°C 左右，少烤一会儿电池。
   5. 继续打印。
6. 打完后打磨，上木蜡油或者刷漆。
