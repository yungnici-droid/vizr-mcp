import AppKit
import Foundation
import ScreenCaptureKit
import AVFoundation
import ImageIO
import UniformTypeIdentifiers

struct Area: Decodable {
    let x, y, width, height: Int
}

struct Request: Decodable {
    let action: String
    let windowId, displayId: UInt32?
    let region: Area?
    let bundleId: String?
    let allowedApps: [String]?
    let path: String?
    let fps, maxDuration: Int?
}

func send(_ object: [String: Any]) {
    guard let bytes = try? JSONSerialization.data(withJSONObject: object) else { exit(2) }
    FileHandle.standardOutput.write(bytes + Data([10]))
}

func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(2)
}

func bounds(_ rect: CGRect) -> [String: CGFloat] {
    ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
}

@available(macOS 15.0, *)
final class Recorder: NSObject, SCRecordingOutputDelegate, SCStreamDelegate {
    var stream: SCStream?
    var output: SCRecordingOutput?
    var finishing = false
    var info: [String: Any] = [:]
    var limit = 30
    private var started = DispatchTime.now()
    private var timer: DispatchWorkItem?

    private func schedule(_ seconds: Int) {
        timer?.cancel()
        limit = seconds
        let task = DispatchWorkItem { [weak self] in self?.stop("timeout") }
        timer = task
        DispatchQueue.main.asyncAfter(deadline: started + .seconds(seconds), execute: task)
    }

    private func command(_ line: String) {
        guard !finishing else { return }
        if line == "stop" { stop("stopped"); return }
        guard let seconds = Int(line), (1...600).contains(seconds),
              DispatchTime.now() < started + .seconds(min(limit, seconds)) else {
            send(["event": "rejected"])
            return
        }
        schedule(seconds)
        send(["event": "adjusted", "seconds": seconds])
    }
    var reason = "stopped"

    func begin(_ filter: SCContentFilter, _ config: SCStreamConfiguration, _ url: URL) async throws {
        let options = SCRecordingOutputConfiguration()
        options.outputURL = url
        options.outputFileType = .mov
        options.videoCodecType = .h264
        let writer = SCRecordingOutput(configuration: options, delegate: self)
        let capture = SCStream(filter: filter, configuration: config, delegate: self)
        stream = capture
        output = writer
        try capture.addRecordingOutput(writer)
        try await capture.startCapture()
    }

    func recordingOutputDidStartRecording(_ recordingOutput: SCRecordingOutput) {
        DispatchQueue.main.async {
            self.started = .now()
            self.schedule(self.limit)
            self.info["event"] = "started"
            send(self.info)
            // A closed pipe also stops recording if the MCP host exits unexpectedly.
            DispatchQueue.global().async {
                while let line = readLine() {
                    DispatchQueue.main.async { self.command(line) }
                }
                DispatchQueue.main.async { self.stop("disconnect") }
            }
        }
    }

    func stop(_ why: String) {
        guard !finishing else { return }
        finishing = true
        timer?.cancel()
        send(["event": "stopping"])
        reason = why
        stream?.stopCapture { error in
            if let error = error { fail(error.localizedDescription) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { fail("Recording finalization timed out") }
    }

    func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) {
        DispatchQueue.main.async {
            let duration = recordingOutput.recordedDuration.seconds
            send(["event": "finished", "reason": self.reason, "duration": duration.isFinite ? duration : 0])
            exit(0)
        }
    }

    func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: Error) {
        fail(error.localizedDescription)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { fail(error.localizedDescription) }
}

@available(macOS 14.0, *)
func run(_ req: Request) async throws {
    guard CGPreflightScreenCaptureAccess() else {
        fail("Screen Recording permission required. Grant access to the MCP host in System Settings, then reconnect.")
    }
    // Only search other Spaces for an explicitly targeted app.
    let includeOtherSpaces = req.bundleId != nil && (req.action == "windows" || req.action == "shot")
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: !includeOtherSpaces)
    let displays = content.displays
    let windows = content.windows.filter { window in
        guard let app = window.owningApplication, window.windowLayer == 0,
              (includeOtherSpaces || window.isOnScreen), !window.frame.isEmpty else { return false }
        return (req.allowedApps?.contains(app.bundleIdentifier) ?? true)
            && (req.bundleId == nil || req.bundleId == app.bundleIdentifier)
    }
    if req.action == "windows" {
        let rows: [[String: Any]] = windows.map { w in
            ["windowId": w.windowID, "app": w.owningApplication!.applicationName,
             "bundleId": w.owningApplication!.bundleIdentifier, "title": w.title ?? "",
             "onScreen": w.isOnScreen, "bounds": bounds(w.frame)]
        }
        send(["windows": rows, "units": "global logical points, top-left origin"])
        return
    }
    if req.action == "displays" {
        let rows: [[String: Any]] = displays.map { d in
            let filter = SCContentFilter(display: d, excludingWindows: [])
            return ["displayId": d.displayID, "main": d.displayID == CGMainDisplayID(),
                    "bounds": bounds(d.frame), "scale": filter.pointPixelScale]
        }
        send(["displays": rows, "units": "global logical points, top-left origin"])
        return
    }

    guard let path = req.path else { fail("Missing destination") }
    let url = URL(fileURLWithPath: path)
    let filter: SCContentFilter
    let config = SCStreamConfiguration()
    let area: CGRect
    var info: [String: Any] = [:]
    if let id = req.windowId {
        guard let window = windows.first(where: { $0.windowID == id }) else {
            fail("Window unavailable or outside the allowed apps. Refresh list_windows.")
        }
        filter = SCContentFilter(desktopIndependentWindow: window)
        config.ignoreShadowsSingleWindow = true
        area = filter.contentRect
        info["windowId"] = id
        info["app"] = window.owningApplication!.applicationName
        info["bundleId"] = window.owningApplication!.bundleIdentifier
    } else {
        guard req.allowedApps == nil, req.bundleId == nil else { fail("Only window capture allowed") }
        let id = req.displayId ?? CGMainDisplayID()
        guard let screen = displays.first(where: { $0.displayID == id }) else { fail("Display unavailable") }
        filter = SCContentFilter(display: screen, excludingWindows: [])
        let full = CGRect(origin: .zero, size: screen.frame.size)
        if let r = req.region {
            area = CGRect(x: r.x, y: r.y, width: r.width, height: r.height)
            guard full.contains(area), !area.isEmpty else { fail("Region exceeds display bounds in points") }
            config.sourceRect = area
        } else { area = full }
        info["displayId"] = id
    }
    let scale = CGFloat(filter.pointPixelScale)
    var w = Int((area.width * scale).rounded())
    var h = Int((area.height * scale).rounded())
    if req.action == "record" {
        // Keep the encoded image within the H.264 hardware encoder limits.
        let ratio = min(1.0, 4096.0 / Double(w), 2304.0 / Double(h))
        w = Int(Double(w) * ratio) / 2 * 2
        h = Int(Double(h) * ratio) / 2 * 2
    }
    guard w > 0, h > 0 else { fail("Empty capture area") }
    config.width = w
    config.height = h
    config.capturesAudio = false
    config.showsCursor = false
    info["width"] = w
    info["height"] = h
    info["points"] = bounds(area)
    if req.action == "shot" {
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
            fail("Cannot open screenshot file")
        }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { fail("Cannot save screenshot") }
        info["width"] = image.width
        info["height"] = image.height
        send(info)
        return
    }
    guard #available(macOS 15.0, *) else { fail("Agent recording requires macOS 15 or later") }
    guard req.action == "record" else { fail("Unknown action") }
    config.minimumFrameInterval = CMTime(value: 1, timescale: Int32(req.fps ?? 30))
    let recorder = Recorder()
    recorder.info = info
    recorder.limit = min(600, max(1, req.maxDuration ?? 30))
    try await recorder.begin(filter, config, url)
    // Hold the stream until its delegate finishes writing the file.
    while true {
        try await Task.sleep(nanoseconds: 1_000_000_000)
        withExtendedLifetime(recorder) {}
    }
}

@main
struct AgentCapture {
    static func main() async {
        NSApplication.shared.setActivationPolicy(.prohibited)
        guard #available(macOS 14.0, *) else { fail("Agent capture requires macOS 14 or later") }
        guard CommandLine.arguments.count == 2 else { fail("Expected a request") }
        do {
            let request = try JSONDecoder().decode(Request.self, from: Data(CommandLine.arguments[1].utf8))
            try await run(request)
        } catch { fail(error.localizedDescription) }
    }
}
