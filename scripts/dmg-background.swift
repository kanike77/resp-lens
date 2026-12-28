import AppKit

// 坐标以 Finder 内容区左上角为原点，图标和文件名由 Finder 绘制。
let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let version = CommandLine.arguments[2]
let width = 660, height = 400

func color(_ rgb: Int, alpha: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
            blue: CGFloat(rgb & 255) / 255, alpha: alpha)
}

func drawBackground(_ ctx: CGContext) {
    func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: CGFloat(height) - y) }

    func label(_ text: String, y: CGFloat, size: CGFloat, weight: NSFont.Weight, ink: Int) {
        let style: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: size, weight: weight), .foregroundColor: color(ink)
        ]
        let bounds = text.size(withAttributes: style)
        text.draw(at: point((CGFloat(width) - bounds.width) / 2, y + bounds.height / 2), withAttributes: style)
    }

    // 两侧的光晕和细圆弧留出中央拖放路径。
    ctx.setFillColor(color(0xFAFBFD).cgColor)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    for (x, y, hue) in [(-26, 32, 0xF3463A), (686, 368, 0x368BEE)] {
        let center = point(CGFloat(x), CGFloat(y))
        let glow = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB),
                              colors: [color(hue, alpha: 0.11).cgColor, color(hue, alpha: 0).cgColor] as CFArray,
                              locations: nil)!
        ctx.drawRadialGradient(glow, startCenter: center, startRadius: 0, endCenter: center, endRadius: 295, options: [])
        ctx.setStrokeColor(color(hue, alpha: 0.095).cgColor)
        ctx.setLineWidth(0.8)
        for r: CGFloat in [92, 116, 140] {
            ctx.strokeEllipse(in: CGRect(x: center.x-r, y: center.y-r, width: 2*r, height: 2*r))
        }
    }
    label("RESP Lens", y: 50, size: 31, weight: .bold, ink: 0x19263A)
    label("v\(version)   ·   macOS   ·   Apple silicon", y: 83, size: 13, weight: .medium, ink: 0x596B83)

    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    ctx.setLineWidth(4)
    for i in 0...2 {
        let x = CGFloat(277 + i * 12)
        ctx.setStrokeColor(color(0xE5362F, alpha: 0.2 * CGFloat(i + 1)).cgColor)
        ctx.move(to: point(x, 187))
        ctx.addLine(to: point(x+2, 187))
        ctx.strokePath()
    }
    ctx.setStrokeColor(color(0xE5362F).cgColor)
    ctx.addLines(between: [point(315, 187), point(379, 187)])
    ctx.addLines(between: [point(366, 174), point(379, 187), point(366, 200)])
    ctx.strokePath()

    label("将 RESP Lens 拖入「应用程序」", y: 321, size: 17, weight: .semibold, ink: 0x223147)
    label("Drag RESP Lens to Applications", y: 349, size: 14, weight: .regular, ink: 0x596B83)
}

// dmgbuild 会将两张同名的 1x / 2x 背景合并到同一个多分辨率 TIFF 中。
for scale in [1, 2] {
    let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width * scale, pixelsHigh: height * scale,
                                 bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                 colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    image.size = NSSize(width: width, height: height)
    let graphics = NSGraphicsContext(bitmapImageRep: image)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = graphics
    drawBackground(graphics.cgContext)
    NSGraphicsContext.restoreGraphicsState()
    let name = scale == 1 ? "background.png" : "background@2x.png"
    try image.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(name))
}
