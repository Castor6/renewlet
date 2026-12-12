import SwiftUI

final class DesktopPanel: NSPanel {
    private static let frameKey = "desktopFrame"
    private let defaults: UserDefaults

    init(store: Store, defaults: UserDefaults = .standard, settings: @escaping () -> Void) {
        self.defaults = defaults
        super.init(
            contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: false)
        level = .init(rawValue: Int(CGWindowLevelForKey(.desktopIconWindow)) + 1)
        collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
        hidesOnDeactivate = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        isReleasedWhenClosed = false
        isExcludedFromWindowsMenu = true
        isMovable = true
        minSize = NSSize(width: 308, height: 248)
        let host = NSHostingView(rootView: Card(store: store, settings: settings))
        host.sizingOptions = []
        contentView = host
        restore()
    }

    func restore(reset: Bool = false) {
        guard let main = NSScreen.main?.visibleFrame else { return }
        var rect = NSRect(x: main.minX + 24, y: main.maxY - 360, width: 360, height: 336)
        if !reset, let saved = defaults.string(forKey: Self.frameKey) {
            let old = NSRectFromString(saved)
            if NSScreen.screens.contains(where: { $0.visibleFrame.contains(old) }) { rect = old }
        }
        setFrame(rect, display: true)
        savePosition()
    }

    func savePosition() {
        defaults.set(NSStringFromRect(frame), forKey: Self.frameKey)
    }
}

struct WindowHandle: NSViewRepresentable {
    let resize: Bool
    func makeNSView(context: Context) -> Handle { Handle(resize: resize) }
    func updateNSView(_ view: Handle, context: Context) {}

    final class Handle: NSView {
        let resize: Bool
        private var start = NSPoint.zero
        private var original = NSRect.zero

        init(resize: Bool) {
            self.resize = resize
            super.init(frame: .zero)
        }
        required init?(coder: NSCoder) { nil }
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func resetCursorRects() {
            addCursorRect(bounds, cursor: resize ? .crosshair : .openHand)
        }

        override func mouseDown(with event: NSEvent) {
            guard let panel = window as? DesktopPanel else { return }
            start = NSEvent.mouseLocation
            original = panel.frame
        }

        override func mouseDragged(with event: NSEvent) {
            guard let panel = window as? DesktopPanel else { return }
            let point = NSEvent.mouseLocation
            applyDrag(to: panel, from: original, start: start, point: point)
        }

        func applyDrag(to panel: DesktopPanel, from original: NSRect, start: NSPoint, point: NSPoint) {
            let dx = point.x - start.x
            let dy = point.y - start.y
            if resize, let screen = panel.screen?.visibleFrame {
                let width = max(panel.minSize.width, min(screen.maxX - original.minX, original.width + dx))
                let height = max(panel.minSize.height, min(original.maxY - screen.minY, original.height - dy))
                panel.setFrame(
                    .init(x: original.minX, y: original.maxY - height, width: width, height: height), display: true
                )
            } else if let screen = NSScreen.screens.first(where: { $0.frame.contains(point) })?.visibleFrame {
                panel.setFrameOrigin(
                    .init(
                        x: max(screen.minX, min(original.minX + dx, screen.maxX - original.width)),
                        y: max(screen.minY, min(original.minY + dy, screen.maxY - original.height))
                    ))
            }
        }

        override func mouseUp(with event: NSEvent) {
            (window as? DesktopPanel)?.savePosition()
        }
    }
}
