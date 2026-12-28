# dmgbuild 设置。保留真正的应用和系统目录链接，背景只绘制安装提示。
app = defines["stage"] + "/RESP Lens.app"
files = [app]
symlinks = {"Applications": "/Applications"}
icon = app + "/Contents/Resources/AppIcon.icns"
background = defines["stage"] + "/background.png"
window_rect = ((180, 140), (660, 400))
icon_locations = {"RESP Lens.app": (166, 187), "Applications": (494, 187)}
icon_size = 128
text_size = 14
format = "UDZO"
