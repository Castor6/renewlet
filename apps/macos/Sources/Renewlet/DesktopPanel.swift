import SwiftUI

final class DesktopPanel: NSPanel {
    private static let frameKey = "desktopFrame"
    private let defaults: UserDefaults
    private var drag: (origin: NSRect, start: NSPoint, resize: Bool)?
    fileprivate let controls = NSHashTable<NSView>.weakObjects()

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

    private func savePosition() {
        defaults.set(NSStringFromRect(frame), forKey: Self.frameKey)
    }

    override func sendEvent(_ event: NSEvent) {
        switch event.type {
        case .leftMouseDown:
            drag = nil
            let point = event.locationInWindow
            // Let buttons, scroll bars and double clicks keep their normal AppKit behavior.
            let control = controls.allObjects.first { $0.convert($0.bounds, to: nil).contains(point) }
            let resize = control is ResizeRegion
            let hit = contentView?.superview?.hitTest(point)
            if (control == nil || resize) && !(hit is NSScroller) && event.clickCount == 1 {
                drag = (frame, convertPoint(toScreen: point), resize)
            }
        case .leftMouseDragged:
            if let drag {
                let point = convertPoint(toScreen: event.locationInWindow)
                let dx = point.x - drag.start.x
                let dy = point.y - drag.start.y
                // Small pointer movements during a click should not shift the card.
                if drag.origin != frame || max(abs(dx), abs(dy)) >= 3 {
                    if drag.resize {
                        resize(from: drag.origin, dx: dx, dy: dy)
                    } else if let screen = NSScreen.screens.first(where: { $0.frame.contains(point) }) {
                        move(from: drag.origin, dx: dx, dy: dy, within: screen.visibleFrame)
                    }
                }
            }
        case .leftMouseUp:
            if let drag, drag.origin != frame { savePosition() }
            drag = nil
        default: break
        }
        super.sendEvent(event)
    }

    private func resize(from original: NSRect, dx: CGFloat, dy: CGFloat) {
        guard let screen = screen?.visibleFrame else { return }
        let width = max(minSize.width, min(screen.maxX - original.minX, original.width + dx))
        let height = max(minSize.height, min(original.maxY - screen.minY, original.height - dy))
        setFrame(.init(x: original.minX, y: original.maxY - height, width: width, height: height), display: true)
    }

    private func move(from original: NSRect, dx: CGFloat, dy: CGFloat, within screen: NSRect) {
        setFrameOrigin(
            .init(
                x: max(screen.minX, min(original.minX + dx, screen.maxX - original.width)),
                y: max(screen.minY, min(original.minY + dy, screen.maxY - original.height))
            ))
    }
}

// Keep the non-draggable regions in sync with SwiftUI as the toolbar changes on hover.
private class ControlRegion: NSView {
    override func viewWillMove(toWindow newWindow: NSWindow?) {
        (window as? DesktopPanel)?.controls.remove(self)
        super.viewWillMove(toWindow: newWindow)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        (window as? DesktopPanel)?.controls.add(self)
    }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

private final class ResizeRegion: ControlRegion {}

struct WindowControl: NSViewRepresentable {
    var resize = false
    func makeNSView(context: Context) -> NSView { resize ? ResizeRegion() : ControlRegion() }
    func updateNSView(_ view: NSView, context: Context) {}
}
