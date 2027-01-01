// Run from a logged-in Mac desktop. Only operate on the processes we launch.
import AppKit
import CoreGraphics
import Darwin
import Foundation

private let identifier = "io.github.kiritoxdone.toneply"

private struct Failure: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

private struct Trial {
    let visibleMs: Double
    let footprintMiB: Double
}

private func now() -> Double {
    Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000
}

private func wait(upTo seconds: Double, for condition: () -> Bool) -> Bool {
    let deadline = now() + seconds
    repeat {
        if condition() { return true }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
    } while now() < deadline
    return condition()
}

private func mainWindowVisible(_ pid: pid_t) -> Bool {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]]
    return list?.contains { row in
        guard row[kCGWindowOwnerPID as String] as? Int32 == pid,
              row[kCGWindowLayer as String] as? Int == 0,
              row[kCGWindowIsOnscreen as String] as? Bool == true,
              let bounds = row[kCGWindowBounds as String] as? [String: Double],
              let width = bounds["Width"], let height = bounds["Height"] else { return false }
        // Exclude auxiliary panels and the mini player.
        return width >= 760 && height >= 540
    } ?? false
}

private func trial(_ executable: URL) throws -> Trial {
    guard NSRunningApplication.runningApplications(withBundleIdentifier: identifier).isEmpty else {
        throw Failure("Quit Toneply before running the launch check.")
    }
    let fm = FileManager.default
    let home = fm.temporaryDirectory.appendingPathComponent("toneply-launch-" + UUID().uuidString)
    let tmp = home.appendingPathComponent("tmp")
    try fm.createDirectory(at: tmp, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let child = Process()
    defer {
        if child.isRunning {
            child.terminate()
            _ = wait(upTo: 2) { !child.isRunning }
        }
        if !child.isRunning { try? fm.removeItem(at: home) }
    }
    child.executableURL = executable
    child.currentDirectoryURL = home
    child.environment = [
        "HOME": home.path, "CFFIXED_USER_HOME": home.path, "TMPDIR": tmp.path + "/",
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8"
    ]
    let started = now()
    try child.run()
    let pid = child.processIdentifier
    guard wait(upTo: 8, for: { !child.isRunning || mainWindowVisible(pid) }), child.isRunning else {
        throw Failure("The new process did not show a main window within eight seconds.")
    }
    let elapsed = (now() - started) * 1000
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.8))
    guard child.isRunning, mainWindowVisible(pid),
          let app = NSRunningApplication(processIdentifier: pid), app.bundleIdentifier == identifier else {
        throw Failure("The new window did not stay visible.")
    }
    var usage = rusage_info_v2()
    let result = withUnsafeMutablePointer(to: &usage) { pointer in
        pointer.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
            proc_pid_rusage(pid, RUSAGE_INFO_V2, $0)
        }
    }
    guard result == 0, usage.ri_phys_footprint > 0 else { throw Failure("Cannot read the process footprint.") }
    guard app.terminate(), wait(upTo: 5, for: { !child.isRunning }),
          child.terminationReason == .exit, child.terminationStatus == 0 else {
        throw Failure("The test process did not quit normally.")
    }
    let support = home.appendingPathComponent("Library/Application Support/" + identifier)
    guard fm.fileExists(atPath: support.path) else { throw Failure("Expected an isolated data directory.") }
    return Trial(visibleMs: elapsed, footprintMiB: Double(usage.ri_phys_footprint) / 1_048_576)
}

private func run() throws {
    guard CommandLine.arguments.count == 2 else { throw Failure("Pass the path to a built Toneply.app.") }
    let url = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).standardizedFileURL
    guard let bundle = Bundle(url: url), bundle.bundleIdentifier == identifier,
          let executable = bundle.executableURL, executable.lastPathComponent == "Toneply" else {
        throw Failure("Expected a Toneply application bundle.")
    }
    print("trial\tvisible_ms\tfootprint_mib_at_800ms")
    var trials: [Trial] = []
    for index in 1...3 {
        let entry = try trial(executable)
        trials.append(entry)
        print(String(format: "%d\t%.1f\t%.2f", index, entry.visibleMs, entry.footprintMiB))
    }
    print(String(format: "median\t%.1f\t%.2f", trials.map(\.visibleMs).sorted()[1],
                 trials.map(\.footprintMiB).sorted()[1]))
}

do {
    try run()
} catch {
    FileHandle.standardError.write(Data("Launch check failed: \(error)\n".utf8))
    exit(1)
}
