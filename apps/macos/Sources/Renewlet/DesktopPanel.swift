import SwiftUI

final class DesktopPanel: NSPanel {
    private static let frameKey = "desktopFrame"
    private static let screenKey = "desktopScreen"
    private static let boundsKey = "desktopVisibleFrame"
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
        guard let main = NSScreen.main else { return }
        let screens = [main] + NSScreen.screens.filter { $0 != main }
        restore(on: screens.map { Display(id: $0.displayID, bounds: $0.visibleFrame) }, reset: reset)
    }

    struct Display {
        let id: String?
        let bounds: NSRect
    }

    func restore(on displays: [Display], reset: Bool = false) {
        guard let main = displays.first else { return }
        let saved = NSRectFromString(defaults.string(forKey: Self.frameKey) ?? "")
        var bounds = main.bounds
        var rect = NSRect(x: bounds.minX + 24, y: bounds.maxY - 360, width: 360, height: 336)
        if !reset, !saved.isEmpty, !saved.isInfinite {
            rect = saved
            if let id = defaults.string(forKey: Self.screenKey) {
                bounds = displays.first { $0.id == id }?.bounds ?? main.bounds
            } else {
                // Older installations only saved global coordinates.
                bounds = displays.max { overlap($0.bounds, saved) < overlap($1.bounds, saved) }?.bounds ?? bounds
            }
            let previous = NSRectFromString(defaults.string(forKey: Self.boundsKey) ?? "")
            if !previous.isEmpty {
                // Keep the margins to the nearest edges, even when a display is temporarily absent.
                let right = previous.maxX - saved.maxX < saved.minX - previous.minX
                let top = previous.maxY - saved.maxY < saved.minY - previous.minY
                rect.origin.x += right ? bounds.maxX - previous.maxX : bounds.minX - previous.minX
                rect.origin.y += top ? bounds.maxY - previous.maxY : bounds.minY - previous.minY
            }
        }
        rect.size.width = max(minSize.width, min(rect.width, bounds.width))
        rect.size.height = max(minSize.height, min(rect.height, bounds.height))
        rect.origin.x = max(bounds.minX, min(rect.minX, bounds.maxX - rect.width))
        rect.origin.y = max(bounds.minY, min(rect.minY, bounds.maxY - rect.height))
        setFrame(rect, display: true)
        // Login and display changes can report transient bounds. Only user actions change the preference.
        if reset { savePosition() }
    }

    private func overlap(_ bounds: NSRect, _ rect: NSRect) -> CGFloat {
        let intersection = bounds.intersection(rect)
        return intersection.width * intersection.height
    }

    private func savePosition() {
        defaults.set(NSStringFromRect(frame), forKey: Self.frameKey)
        defaults.set(screen?.displayID, forKey: Self.screenKey)
        defaults.set(screen.map { NSStringFromRect($0.visibleFrame) }, forKey: Self.boundsKey)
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

private extension NSScreen {
    var displayID: String? {
        guard let number = deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID,
            let uuid = CGDisplayCreateUUIDFromDisplayID(number)?.takeRetainedValue()
        else { return nil }
        return CFUUIDCreateString(nil, uuid) as String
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
