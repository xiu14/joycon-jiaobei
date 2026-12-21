# 筊杯外壳（3D 打印）

把一只 Switch 1 代 Joy-Con 装进半月形外壳：按键面朝上放进底壳，盖子扣在上面罩住摇杆。盖子是平面，底壳是凸面，扔起来像真筊杯。App 本来就把「按键面朝上」算作平面朝上，所以不用改代码。

外壳前后对称，左右手柄用同一套文件（右手柄调个头放），打两套就行。

## 生成

```bash
python3 -m venv hardware/.venv
hardware/.venv/bin/pip install cadquery
hardware/.venv/bin/python hardware/jiaobei_shell.py   # out/base.stl、lid.stl、fit-frame.stl
hardware/.venv/bin/python hardware/section_svg.py     # out/section.svg 截面图
```

所有尺寸都是 `jiaobei_shell.py` 开头的常量。Joy-Con 的尺寸用的是公开数据（102 × 35.9 × 13.9 mm，摇杆顶到扳机最厚 28.4 mm），没有实测；摇杆和扳机各占多少没有公开数据，两处都留了余量。

预览：在项目根目录跑 `python3 -m http.server 8790 --bind 127.0.0.1`，打开 `http://127.0.0.1:8790/hardware/preview.html?view=exploded`（还有 `assembled`、`convex-up`、`flat-up`、`frame`）。

## 打印

- 材料：TPU 95A。
- 摆放：底壳凸面朝下，盖子平面朝下，都不用支撑（背面的弧度控制在 45° 以内）。
- 先打 `fit-frame.stl`（底壳最上面 6 mm，约 20 g 料），把 Joy-Con 放进去试松紧，再打正式件。太紧或太松就改 `FIT`。
- 直边那侧有一条长窗口，可以看到指示灯，用卡针也能按到配对键。
