# 筊杯外壳（3D 打印，Joy-Con 装在里面）

一只 Switch 1 代 Joy-Con 对应一只筊杯，147 × 67 × 40 mm。每只由圆背壳、底盖和三颗打印的大螺丝组成，螺丝用硬币拧。

Joy-Con 按键面朝圆背，摇杆顶在圆背最高处。所以**平面这侧是 Joy-Con 的背面**，和裸手柄（按键面朝上算平面）相反：装壳后在 App 齿轮菜单里打开「已装筊杯外壳」。

## 生成

```bash
python3 -m venv hardware/.venv
hardware/.venv/bin/pip install manifold3d numpy
hardware/.venv/bin/python hardware/jiaobei_two_part.py   # out/print/*.stl（打印方向）、out/preview/*.stl
```

脚本会检查壁厚（至少 1.8 mm）和零件之间有没有重叠，不合格会报错。

Joy-Con 的长宽厚是公开数据，圆角和 SL/SR 的位置是从正上方拍的照片里量的，误差约一毫米；轮廓松紧和摇杆位置已经用试装件核对过。轮廓试装件不合适的话，改脚本开头的 `JC_OUTER_R`、`FIT`、`STICK_*`；针孔位置是 `WAKE_FROM_TOP`。

**充电**：拧开螺丝，取出 Joy-Con 充。充电线插头要从底端外面推上滑轨，在壳上开口会挖穿尖角，所以没有充电口。

**唤醒**：断线后用牙签从直边的针孔戳一下（里面是 SL/SR 键）。

预览：在项目根目录跑 `python3 -m http.server 8790 --bind 127.0.0.1`，打开 `http://127.0.0.1:8790/hardware/preview.html?view=pair`（另有 `exploded`、`inside`、`section`）。

## 打印

文件已经摆好方向，按原样放，不用支撑。层高 0.2 mm。自动摆放时把间距设到 10 mm。

1. **先打试装件**
   - `screw.stl` 一颗加 `test-screw-block.stl`：三个孔越来越松（`TEST_FITS`，圆点是编号），从没有圆点的那面拧，把最顺的那个填进 `THREAD_FIT`。
   - `test-outline-L.stl`、`test-outline-R.stl`：把 Joy-Con 按键面朝里放进去，看轮廓松紧、摇杆能不能进孔，以及摇杆顶有没有高出框口（不该高出）。
2. **正式打印**：`shell-L`、`shell-R`、`base-L`、`base-R` 各一个，`screw` 六颗。
   - 螺丝壁数调到 4 圈以上、填充 100%。木质 PLA 偏脆，断了就换普通 PLA 或 PETG。
3. **组装**：圆背壳口朝上，Joy-Con 按键面朝下放进去，盖上底盖，拧三颗螺丝，拧到齐平就停。晃动有响声就在 Joy-Con 背面垫一小片毛毡。
