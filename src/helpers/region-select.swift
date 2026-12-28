import Cocoa
import Carbon

// MARK: - Command-line arguments

struct Args {
    var probeFirstFrame = false
    var wait = false
    var delay = 0
    var region: [Int] = []
    var record: Bool = false
    var outputPath: String = ""
    var maxDuration: Int = 600  // safety limit: 10 min
}

func parseArgs() -> Args {
    var args = Args()
    let argv = CommandLine.arguments
    var i = 1
    while i < argv.count {
        switch argv[i] {
        case "--probe-first-frame": args.probeFirstFrame = true
        case "--wait": args.wait = true
        case "--delay":
            i += 1
            if i < argv.count { args.delay = Int(argv[i]) ?? 0 }
        case "--region":
            i += 1
            if i < argv.count { args.region = argv[i].split(separator:",").compactMap { Int($0) } }
        case "--output":
            i += 1
            if i < argv.count {
                args.outputPath = argv[i]
                args.record = true
            }
        case "--max-duration":
            i += 1
            if i < argv.count { args.maxDuration = Int(argv[i]) ?? 600 }
        default: break
        }
        i += 1
    }
    return args
}

let cliArgs = parseArgs()

// MARK: - Selection View (Phase 1: region selection)

class SelectionView: NSView {
    var selectionRect: NSRect?
    var startPoint: NSPoint?
    private var reportedFirstDraw = false
    var mouseLocation: NSPoint?
    var onSelectionComplete: ((NSRect) -> Void)?

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        for area in trackingAreas { removeTrackingArea(area) }
        addTrackingArea(NSTrackingArea(
            rect: bounds,
            options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect],
            owner: self, userInfo: nil
        ))
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor(white: 0, alpha: 0.3).setFill()
        bounds.fill()

        if let rect = selectionRect, rect.width > 0, rect.height > 0 {
            // Clear selected region
            NSColor.clear.setFill()
            rect.fill()

            // White border
            NSColor.white.withAlphaComponent(0.8).setStroke()
            let path = NSBezierPath(rect: rect)
            path.lineWidth = 2
            path.stroke()

            // Size label
            let screen = NSScreen.main!
            let scale = screen.backingScaleFactor
            let label = "\(Int(rect.width * scale)) x \(Int(rect.height * scale))"
            let attrs: [NSAttributedString.Key: Any] = [
                .font: NSFont.monospacedSystemFont(ofSize: 12, weight: .medium),
                .foregroundColor: NSColor.white,
                .backgroundColor: NSColor(white: 0, alpha: 0.6),
            ]
            let size = label.size(withAttributes: attrs)
            label.draw(at: NSPoint(x: rect.midX - size.width / 2, y: rect.maxY + 6), withAttributes: attrs)
        }

        // Draw crosshair at mouse position
        if let m = mouseLocation {
            NSColor.white.withAlphaComponent(0.7).setStroke()
            let vLine = NSBezierPath()
            vLine.move(to: NSPoint(x: m.x, y: 0))
            vLine.line(to: NSPoint(x: m.x, y: bounds.height))
            vLine.lineWidth = 0.5
            vLine.stroke()
            let hLine = NSBezierPath()
            hLine.move(to: NSPoint(x: 0, y: m.y))
            hLine.line(to: NSPoint(x: bounds.width, y: m.y))
            hLine.lineWidth = 0.5
            hLine.stroke()
            if !reportedFirstDraw {
                reportedFirstDraw = true
                let timestamp = Int64(Date().timeIntervalSince1970 * 1000)
                fputs("VIZR_FIRST_DRAW=\(timestamp)\n", stderr)
                if cliArgs.probeFirstFrame {
                    DispatchQueue.main.async { exit(1) }
                }
            }
        }
    }

    override func mouseEntered(with event: NSEvent) {
        NSCursor.hide()
    }

    override func mouseExited(with event: NSEvent) {
        NSCursor.unhide()
    }

    override func mouseMoved(with event: NSEvent) {
        mouseLocation = convert(event.locationInWindow, from: nil)
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        let pt = convert(event.locationInWindow, from: nil)
        startPoint = pt
        mouseLocation = pt
        selectionRect = nil
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start = startPoint else { return }
        let cur = convert(event.locationInWindow, from: nil)
        mouseLocation = cur
        selectionRect = NSRect(
            x: min(start.x, cur.x), y: min(start.y, cur.y),
            width: abs(cur.x - start.x), height: abs(cur.y - start.y)
        )
        needsDisplay = true
    }

    override func mouseUp(with event: NSEvent) {
        NSCursor.unhide()
        guard let rect = selectionRect, rect.width > 4, rect.height > 4 else {
            exit(1)
        }
        onSelectionComplete?(rect)
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 {
            NSCursor.unhide()
            exit(1)
        }
    }

    override var acceptsFirstResponder: Bool { true }
}

// MARK: - Border View (Phase 2: just draws the red border, fully click-through)

class BorderView: NSView {
    var borderRect: NSRect = .zero

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.setFill()
        dirtyRect.fill()

        NSColor.red.withAlphaComponent(0.8).setStroke()
        let path = NSBezierPath(rect: borderRect.insetBy(dx: -2, dy: -2))
        path.lineWidth = 3
        path.stroke()
    }
}

// MARK: - Indicator View (Phase 2: click to stop, shows REC + timer)

class IndicatorView: NSView {
    var status = "REC"
    var elapsed: Int = 0
    var onStop: (() -> Void)?
    var isHovered: Bool = false

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        for area in trackingAreas { removeTrackingArea(area) }
        addTrackingArea(NSTrackingArea(
            rect: bounds,
            options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
            owner: self, userInfo: nil
        ))
    }

    override func draw(_ dirtyRect: NSRect) {
        let bg = NSBezierPath(roundedRect: bounds, xRadius: 8, yRadius: 8)
        let bgColor = isHovered
            ? NSColor(red: 1.0, green: 0, blue: 0, alpha: 0.95)
            : NSColor(red: 0.8, green: 0, blue: 0, alpha: 0.9)
        bgColor.setFill()
        bg.fill()

        let minutes = elapsed / 60
        let seconds = elapsed % 60
        let timeStr = String(format: "%d:%02d", minutes, seconds)

        let recText = "  ● \(status)  \(timeStr)  "
        let hintText = " 点击停止录制  "

        let recAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedSystemFont(ofSize: 13, weight: .bold),
            .foregroundColor: NSColor.white,
        ]
        let hintAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 12, weight: .medium),
            .foregroundColor: NSColor.white.withAlphaComponent(0.7),
        ]

        let recSize = recText.size(withAttributes: recAttrs)
        let hintSize = hintText.size(withAttributes: hintAttrs)

        recText.draw(
            at: NSPoint(x: 4, y: (bounds.height - recSize.height) / 2),
            withAttributes: recAttrs
        )
        hintText.draw(
            at: NSPoint(x: 4 + recSize.width, y: (bounds.height - hintSize.height) / 2),
            withAttributes: hintAttrs
        )
    }

    override func mouseEntered(with event: NSEvent) {
        isHovered = true
        NSCursor.pointingHand.push()
        needsDisplay = true
    }

    override func mouseExited(with event: NSEvent) {
        isHovered = false
        NSCursor.pop()
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        onStop?()
    }

    override var acceptsFirstResponder: Bool { true }
}

// MARK: - Coordinate helpers

struct PixelRegion {
    let x: Int, y: Int, w: Int, h: Int
}

func regionToPixels(_ rect: NSRect) -> PixelRegion {
    let screen = NSScreen.main!
    let scale = screen.backingScaleFactor
    let screenH = screen.frame.height
    return PixelRegion(
        x: Int(rect.origin.x * scale),
        y: Int((screenH - rect.origin.y - rect.height) * scale),
        w: Int(rect.width * scale),
        h: Int(rect.height * scale)
    )
}

// MARK: - App Delegate

class AppDelegate: NSObject, NSApplicationDelegate {
    var selectionWindow: NSWindow!
    var borderWindow: NSWindow?
    var indicatorWindow: NSWindow?
    var ffmpegProcess: Process?
    var elapsedTimer: Timer?
    var statusItem: NSStatusItem?
    @objc func stopFromMenu() { command(1) }
    var pending: (() -> Void)?
    var badge: IndicatorView?
    var points = ""
    var markers: [Double] = []
    var started = 0.0
    var recorded = 0.0
    var paused = false
    var stopping = false
    var cancelled = false
    var parts: [URL] = []
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    func command(_ id: UInt32) {
        if id == 4 {
            cancelled = true
            if let process = ffmpegProcess {
                if process.isRunning { process.interrupt() }
            } else { finish(1) }
            return
        }
        if id == 1, let action = pending { pending = nil; action(); return }
        guard !stopping, !(paused && ffmpegProcess != nil), let view = badge else { return }
        if id == 1 {
            stopping = true
            if paused { joinParts() } else { ffmpegProcess?.interrupt() }
        } else if id == 2 {
            if paused { startPart() }
            else { paused = true; ffmpegProcess?.interrupt() }
        } else if id == 3 && !paused {
            markers.append(recorded + ProcessInfo.processInfo.systemUptime - started)
            view.status = "M" + String(markers.count)
            view.needsDisplay = true
        }
    }

    func registerControls() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            var key = EventHotKeyID()
            let result = GetEventParameter(event, EventParamName(kEventParamDirectObject),
                EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &key)
            if result == noErr { delegate.command(key.id) }
            return result
        }, 1, &spec, nil, nil)
        for (index, code) in [kVK_ANSI_V,kVK_ANSI_P,kVK_ANSI_M,kVK_Escape].enumerated() {
            if !cliArgs.record && index != 0 && index != 3 { continue }
            var ref: EventHotKeyRef?
            let key = EventHotKeyID(signature: 0x565A5252, id: UInt32(index+1))
            let status = RegisterEventHotKey(UInt32(code), UInt32(controlKey | optionKey), key,
                GetApplicationEventTarget(), 0, &ref)
            if status != noErr && index == 0 && cliArgs.wait {
                fputs("Control+Option+V unavailable", stderr); exit(2)
            }
        }
    }

    func finish(_ code: Int32) -> Never {
        try? FileManager.default.removeItem(at: directory)
        exit(code)
    }

    var coords = PixelRegion(x:0,y:0,w:0,h:0)
    var globalEscMonitor: Any?
    var localEscMonitor: Any?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let screen = NSScreen.main else {
            fputs("Error: no main screen\n", stderr)
            exit(2)
        }

        let frame = screen.frame

        // The parent also has a timeout. Close the encoder before that deadline.
        DispatchQueue.main.asyncAfter(deadline:.now() + (cliArgs.record ? 800 : 170)) {
            self.command(4)
        }
        if cliArgs.record || cliArgs.wait || cliArgs.delay > 0 { registerControls() }
        if !cliArgs.region.isEmpty {
            let r = cliArgs.region
            guard r.count == 4 else { exit(2) }
            let rect = NSRect(x: CGFloat(r[0]), y: frame.height-CGFloat(r[1]+r[3]),
                              width: CGFloat(r[2]), height: CGFloat(r[3]))
            guard frame.contains(rect), !rect.isEmpty else { exit(2) }
            onRegionSelected(rect, screenFrame: frame)
            return
        }
        // Selection window
        selectionWindow = NSWindow(
            contentRect: frame, styleMask: .borderless,
            backing: .buffered, defer: false
        )
        selectionWindow.level = .statusBar + 1
        selectionWindow.isOpaque = false
        selectionWindow.backgroundColor = .clear
        selectionWindow.hasShadow = false
        selectionWindow.acceptsMouseMovedEvents = true

        let selView = SelectionView(frame: frame)
        selView.onSelectionComplete = { [weak self] rect in
            self?.onRegionSelected(rect, screenFrame: frame)
        }
        selectionWindow.contentView = selView
        // Draw immediately even if the user keeps the mouse still.
        let pointer = selectionWindow.convertPoint(fromScreen: NSEvent.mouseLocation)
        selView.mouseLocation = selView.bounds.contains(pointer)
            ? pointer : NSPoint(x: selView.bounds.midX, y: selView.bounds.midY)
        selectionWindow.makeFirstResponder(selView)
        selectionWindow.makeKeyAndOrderFront(nil)
        selectionWindow.displayIfNeeded()

        // Escape monitors: global (other apps focused) + local (our app focused)
        globalEscMonitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.keyCode == 53 {
                NSCursor.unhide()
                self?.ffmpegProcess?.interrupt()
                exit(1)
            }
        }
        localEscMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.keyCode == 53 {
                NSCursor.unhide()
                self?.ffmpegProcess?.interrupt()
                exit(1)
            }
            return event
        }
    }

    private func onRegionSelected(_ rect: NSRect, screenFrame: NSRect) {
        selectionWindow?.orderOut(nil)
        if let monitor = globalEscMonitor { NSEvent.removeMonitor(monitor) }
        if let monitor = localEscMonitor { NSEvent.removeMonitor(monitor) }
        points = [Int(rect.minX),Int(screenFrame.height-rect.maxY),Int(rect.width),Int(rect.height)]
            .map(String.init).joined(separator:" ")
        coords = regionToPixels(rect)
        let trigger = {
            DispatchQueue.main.asyncAfter(deadline: .now() + Double(cliArgs.delay) + 0.10) {
                if !cliArgs.record { print(self.points); fflush(stdout); exit(0) }
                self.begin(rect, screenFrame: screenFrame)
            }
        }
        if cliArgs.wait { pending = trigger }
        else { trigger() }
    }

    private func begin(_ rect: NSRect, screenFrame: NSRect) {
        do { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false) }
        catch { exit(2) }
        borderWindow = NSWindow(
            contentRect: screenFrame, styleMask: .borderless,
            backing: .buffered, defer: false
        )
        borderWindow!.level = .floating
        borderWindow!.isOpaque = false
        borderWindow!.backgroundColor = .clear
        borderWindow!.hasShadow = false
        borderWindow!.ignoresMouseEvents = true  // Fully click-through

        let bView = BorderView(frame: screenFrame)
        bView.borderRect = rect
        borderWindow!.contentView = bView
        borderWindow!.orderFront(nil)

        // 2. Create small indicator window above the selection
        let recText = "  ● REC  0:00  "
        let hintText = " 点击停止录制  "
        let recSize = recText.size(withAttributes: [.font: NSFont.monospacedSystemFont(ofSize: 13, weight: .bold)])
        let hintSize = hintText.size(withAttributes: [.font: NSFont.systemFont(ofSize: 12, weight: .medium)])
        let badgeW = recSize.width + hintSize.width + 12
        let badgeH: CGFloat = 30
        let badgeX = max(0,min(screenFrame.width-badgeW,rect.midX-badgeW/2))
        // Place above selection if space allows, otherwise below
        let badgeY: CGFloat
        if rect.maxY + badgeH + 10 < screenFrame.maxY {
            badgeY = rect.maxY + 10  // Above (in AppKit coords, maxY is higher)
        } else {
            badgeY = rect.minY - badgeH - 10  // Below
        }

        let indFrame = NSRect(x: badgeX, y: max(0,badgeY), width: badgeW, height: badgeH)
        indicatorWindow = NSWindow(
            contentRect: indFrame, styleMask: .borderless,
            backing: .buffered, defer: false
        )
        indicatorWindow!.level = .statusBar + 1  // Always on top
        indicatorWindow!.isOpaque = false
        indicatorWindow!.backgroundColor = .clear
        indicatorWindow!.hasShadow = true

        let indView = IndicatorView(frame: NSRect(origin: .zero, size: indFrame.size))
        indView.onStop = { [weak self] in self?.command(1) }
        indicatorWindow!.contentView = indView
        indicatorWindow!.makeFirstResponder(indView)
        indicatorWindow!.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        if badgeY >= 0 {
            indicatorWindow!.orderFrontRegardless()
        } else {
            // Keep the controller out of a full-height recording.
            let item = NSStatusBar.system.statusItem(withLength:NSStatusItem.variableLength)
            statusItem = item
            item.button?.title = "● Vizr"
            item.button?.target = self
            item.button?.action = #selector(stopFromMenu)
        }
        badge = indView
        startPart()
    }

    private func startPart() {
        paused = false
        badge?.status = "REC"
        statusItem?.button?.title = "● Vizr"
        let file = directory.appendingPathComponent("part" + String(parts.count) + ".mov")
        parts.append(file)
        started = ProcessInfo.processInfo.systemUptime

        // 3. Start ffmpeg
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        proc.arguments = [
            "ffmpeg",
            "-f", "avfoundation", "-r", "30", "-i", "Capture screen 0:none",
            "-vf", "crop=\(coords.w):\(coords.h):\(coords.x):\(coords.y)",
            "-c:v", "libx264", "-preset", "ultrafast",
            "-t", String(max(0.1, Double(cliArgs.maxDuration)-recorded)),
            file.path, "-y",
        ]
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        proc.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                self?.partDone()
            }
        }

        do {
            try proc.run()
            ffmpegProcess = proc
        } catch {
            fputs("Failed to start ffmpeg: \(error)\n", stderr)
            exit(2)
        }

        // 4. Elapsed timer
        elapsedTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            self.badge?.elapsed = Int(self.recorded + ProcessInfo.processInfo.systemUptime - self.started)
            self.badge?.needsDisplay = true
        }
    }

    func partDone() {
        elapsedTimer?.invalidate()
        ffmpegProcess = nil
        if cancelled { finish(1) }
        recorded += ProcessInfo.processInfo.systemUptime - started
        if paused && !stopping && recorded < Double(cliArgs.maxDuration) {
            badge?.status = "暂停"
            statusItem?.button?.title = "Ⅱ Vizr"
            badge?.needsDisplay = true
            return
        }
        joinParts()
    }

    func joinParts() {
        let list = directory.appendingPathComponent("list.txt")
        let output = directory.appendingPathComponent("joined.mov")
        do {
            try parts.map { "file " + $0.lastPathComponent }.joined(separator:"\n")
                .write(to:list,atomically:true,encoding:.utf8)
            let joiner = Process()
            joiner.executableURL = URL(fileURLWithPath:"/usr/bin/env")
            joiner.arguments = ["ffmpeg","-v","error","-xerror","-f","concat","-i",list.path,"-c","copy",output.path]
            try joiner.run()
            joiner.waitUntilExit()
            guard joiner.terminationStatus == 0 else { finish(2) }
            try FileManager.default.moveItem(at:output,to:URL(fileURLWithPath:cliArgs.outputPath))
            print(([points] + markers.map { String($0) }).joined(separator:" "))
            fflush(stdout)
            finish(0)
        } catch { fputs("Recording failed: \(error)",stderr); finish(2) }
    }
}

// MARK: - Main

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
if cliArgs.region.isEmpty { app.activate(ignoringOtherApps: true) }
app.run()
