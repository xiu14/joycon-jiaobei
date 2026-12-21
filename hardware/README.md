# 筊杯外壳（3D 打印，Joy-Con 装在里面）

一只 Switch 1 代 Joy-Con 对应一只筊杯，155 × 71 × 40 mm。每只由圆背壳、底盖和三颗打印的大螺丝组成，螺丝用硬币拧。

Joy-Con 按键面朝圆背，摇杆顶在圆背最高处。所以**平面这侧是 Joy-Con 的背面**，和 App 现在的约定（按键面朝上算平面朝上）相反，装壳使用前要先改 App。

## 生成

```bash
python3 -m venv hardware/.venv
hardware/.venv/bin/pip install manifold3d numpy
hardware/.venv/bin/python hardware/jiaobei_two_part.py   # out/print/*.stl（打印方向）、out/preview/*.stl
```

脚本会检查壁厚（至少 1.8 mm）和零件之间有没有重叠，不合格会报错。

**没有实测、要改的尺寸**都在脚本开头：

- Joy-Con：长宽厚是公开数据；圆角 `JC_OUTER_R`、摇杆 `STICK_*`、扳机 `TRIGGER_*` 是估的。
- 针孔：`WAKE_FROM_TOP`（SL/SR，唤醒）、`SYNC_FROM_TOP`（配对键），从 Joy-Con 顶端量起。
- 充电插头：`PLUG_*`。`PLUG_BODY` 填上插头长度才会开充电口，太长会切到尖角，脚本会报错。

预览：在项目根目录跑 `python3 -m http.server 8790 --bind 127.0.0.1`，打开 `http://127.0.0.1:8790/hardware/preview.html?view=pair`（另有 `exploded`、`inside`、`section`）。

## 打印

文件已经摆好方向，按原样放，不用支撑。层高 0.2 mm。

1. **先打试装件**
   - `screw.stl` 一颗加 `test-screw-block.stl`：拧着太紧就加大 `THREAD_FIT`，太松就减小。
   - `test-outline-L.stl`、`test-outline-R.stl`：Joy-Con 按键面朝下放进去，看轮廓松紧，以及摇杆能不能穿过去。
2. **正式打印**：`shell-L`、`shell-R`、`base-L`、`base-R` 各一个，`screw` 六颗。
   - 螺丝壁数调到 4 圈以上、填充 100%。木质 PLA 偏脆，断了就换普通 PLA 或 PETG。
3. **组装**：圆背壳口朝上，Joy-Con 按键面朝下放进去，盖上底盖，拧三颗螺丝，拧到齐平就停。晃动有响声就在 Joy-Con 背面垫一小片毛毡。
