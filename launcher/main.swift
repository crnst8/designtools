// main.swift — menu bar launcher for the Design Tools dev stack.
// Build with launcher/build.sh. No window, no Dock icon: the menu is the app.

import AppKit

// ─── CONFIG ─────────────────────────────────────────────────────────────────

private let appName    = "Design Tools"
private let devScript  = "dev"                        // ./dev {start|stop|restart}
private let terminal   = "Ghostty"                    // /Applications/<name>.app
private let logCommand = "tail -F .dev/backend.log .dev/frontend.log"
private let plistKey   = "ProjectDirectory"           // must match build.sh

/// Opened by "Open in Browser".
private let primaryURL = URL(string: "http://localhost:5180")!

/// Every service that must answer before the stack counts as up.
///
/// `strict` is per-service on purpose. Vite has no health endpoint, so any HTTP
/// response proves it is listening (§3) — a 404 still counts. The API does have
/// one, and `/api/health` runs `SELECT 1`, so requiring a 2xx there covers
/// Postgres for free: db down → api 500 → "api down", not a false "running".
private let services = [
    (name: "web", url: URL(string: "http://localhost:5180")!,            strict: false),
    (name: "api", url: URL(string: "http://localhost:3031/api/health")!, strict: true),
]

private let startupTimeout: TimeInterval = 180
private let openBrowserAtLaunchKey = "OpenBrowserAtLaunch"

// ─── Helpers ────────────────────────────────────────────────────────────────

private func shellQuote(_ v: String) -> String {
    "'" + v.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

private func resolveProjectDirectory() -> String? {
    let fm = FileManager.default
    let sibling = Bundle.main.bundleURL.deletingLastPathComponent()
    if fm.isExecutableFile(atPath: sibling.appendingPathComponent(devScript).path) {
        return sibling.path
    }
    if let baked = Bundle.main.object(forInfoDictionaryKey: plistKey) as? String,
       fm.isExecutableFile(atPath: (baked as NSString).appendingPathComponent(devScript)) {
        return baked
    }
    return nil
}

private enum StackState {
    case starting, running, partial, stopping, stopped, failed

    /// Silhouettes, not fills: state has to be readable at 18px in a glance.
    var symbolName: String {
        switch self {
        case .starting, .stopping: return "arrow.triangle.2.circlepath"
        case .running:             return "paintpalette.fill"
        case .partial:             return "exclamationmark.circle"
        case .stopped:             return "paintpalette"
        case .failed:              return "exclamationmark.triangle"
        }
    }
    var isBusy: Bool { self == .starting || self == .stopping }
    var isUp: Bool { self == .running || self == .partial }
}

// ─── App ────────────────────────────────────────────────────────────────────

final class Launcher: NSObject, NSApplicationDelegate {

    private var statusItem: NSStatusItem!
    private let menu = NSMenu()
    private let statusLine   = NSMenuItem(title: appName, action: nil, keyEquivalent: "")
    private let browserItem  = NSMenuItem()
    private let terminalItem = NSMenuItem()
    private let logsItem     = NSMenuItem()
    private let restartItem  = NSMenuItem()
    private let powerItem    = NSMenuItem()
    private let autoOpenItem = NSMenuItem()

    private var projectDir: String!
    private var state: StackState = .starting
    private var detail = "starting…"
    private var pollTimer: Timer?
    private var startedAt = Date()
    private var openedThisRun = false
    private var terminating = false

    /// In-flight dev run. Held so a second action does not stack two shell runs
    /// on the same ports.
    private var devTask: Process?

    private lazy var probeSession: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 2
        c.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        return URLSession(configuration: c)
    }()

    // MARK: Lifecycle

    func applicationDidFinishLaunching(_ n: Notification) {
        guard let dir = resolveProjectDirectory() else {
            let a = NSAlert()
            a.alertStyle = .critical
            a.messageText = "\(appName) can't find the project"
            a.informativeText = "No executable \(devScript) beside the app, and the "
                + "path recorded at build time is gone. Re-run launcher/build.sh."
            a.runModal()
            NSApp.terminate(nil); return
        }
        projectDir = dir
        buildMenu(); installStatusItem()

        // Attach to a stack that is already up rather than colliding with it.
        probe { up, _ in
            if up.count == services.count {
                self.transition(.running, "already running")
            } else {
                self.start(portsHeld: !up.isEmpty)
            }
            self.startPolling()
        }
    }

    func applicationShouldTerminate(_ s: NSApplication) -> NSApplication.TerminateReply {
        guard !terminating else { return .terminateNow }
        terminating = true
        transition(.stopping, "shutting down…")
        pollTimer?.invalidate()

        // Without this, backgrounded servers outlive the launcher and hold ports.
        var replied = false
        let reply = { guard !replied else { return }; replied = true
                      NSApp.reply(toApplicationShouldTerminate: true) }
        runDev(["stop"]) { _ in reply() }
        // Quit must always finish, even if stop wedges on an unresponsive Docker.
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { reply() }
        return .terminateLater
    }

    // MARK: Menu

    private func installStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.menu = menu
        statusItem.button?.imagePosition = .imageOnly
        render()
    }

    private func buildMenu() {
        statusLine.isEnabled = false
        configure(browserItem,  "Open in Browser", #selector(openBrowser),  "o")
        configure(terminalItem, "Open Terminal",   #selector(openTerminal), "t")
        configure(logsItem,     "View Logs",       #selector(viewLogs),     "l")
        configure(restartItem,  "Restart",         #selector(restart),      "r")
        configure(powerItem,    "Stop Servers",    #selector(togglePower),  "s")
        configure(autoOpenItem, "Open Browser at Launch", #selector(toggleAutoOpen), "")
        autoOpenItem.state = UserDefaults.standard.bool(forKey: openBrowserAtLaunchKey) ? .on : .off

        let quit = NSMenuItem(title: "Quit \(appName)", action: #selector(quit), keyEquivalent: "q")
        quit.target = self

        for item in [statusLine, .separator(), browserItem, terminalItem, logsItem,
                     .separator(), restartItem, powerItem,
                     .separator(), autoOpenItem, .separator(), quit] {
            menu.addItem(item)
        }
    }

    private func configure(_ i: NSMenuItem, _ t: String, _ a: Selector, _ k: String) {
        i.title = t; i.action = a; i.keyEquivalent = k; i.target = self
    }

    private func render() {
        let image = NSImage(systemSymbolName: state.symbolName, accessibilityDescription: appName)
        image?.isTemplate = true
        statusItem.button?.image = image
        statusItem.button?.toolTip = "\(appName) — \(detail)"

        statusLine.title  = "\(appName) — \(detail)"
        browserItem.isEnabled = state.isUp
        restartItem.isEnabled = !state.isBusy
        powerItem.isEnabled   = !state.isBusy
        powerItem.title = state.isUp ? "Stop Servers" : "Start Servers"
    }

    private func transition(_ s: StackState, _ d: String) { state = s; detail = d; render() }

    // MARK: Actions

    @objc private func openBrowser()  { NSWorkspace.shared.open(primaryURL) }
    @objc private func openTerminal() { openTerm(command: nil) }
    @objc private func viewLogs()     { openTerm(command: logCommand) }
    @objc private func quit()         { NSApp.terminate(nil) }

    @objc private func restart() {
        transition(.starting, "restarting…")
        startedAt = Date(); openedThisRun = false
        runDev(["restart"]) { status in
            if status != 0 { self.transition(.failed, "restart failed — see View Logs") }
            self.poll()
        }
    }

    @objc private func togglePower() {
        if state.isUp {
            transition(.stopping, "stopping…")
            runDev(["stop"]) { _ in self.poll() }
        } else {
            probe { up, _ in self.start(portsHeld: !up.isEmpty) }
        }
    }

    @objc private func toggleAutoOpen() {
        let next = autoOpenItem.state != .on
        autoOpenItem.state = next ? .on : .off
        UserDefaults.standard.set(next, forKey: openBrowserAtLaunchKey)
    }

    /// `portsHeld` picks the verb. `dev start` skips any service whose pidfile
    /// names a live process, so a wedged-but-alive server would never be
    /// replaced and the launcher would sit in `starting` until the timeout.
    /// `restart` stops first, which clears both the pidfiles and the ports.
    private func start(portsHeld: Bool = false) {
        transition(.starting, portsHeld ? "clearing stale ports…" : "starting…")
        startedAt = Date(); openedThisRun = false
        runDev([portsHeld ? "restart" : "start"]) { status in
            if status != 0 { self.transition(.failed, "start failed — see View Logs") }
            self.poll()
        }
    }

    // MARK: Running dev

    /// Run ./dev through a LOGIN SHELL. An app launched from Finder inherits a
    /// bare PATH — no Homebrew, no OrbStack — so node/npm/docker are missing
    /// unless ~/.zprofile has been read first.
    private func runDev(_ args: [String], completion: ((Int32) -> Void)? = nil) {
        if let running = devTask, running.isRunning { running.terminate() }

        let command = "cd \(shellQuote(projectDir)) && ./\(devScript) "
            + args.map(shellQuote).joined(separator: " ")
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/zsh")
        task.arguments = ["-lc", command]

        // dev's own output — docker failures, npm install, port kills — never
        // reaches backend.log, because it happens before any server starts.
        let logPath = (projectDir as NSString).appendingPathComponent(".dev/launcher.log")
        let fm = FileManager.default
        try? fm.createDirectory(atPath: (logPath as NSString).deletingLastPathComponent,
                                withIntermediateDirectories: true)
        if !fm.fileExists(atPath: logPath) { fm.createFile(atPath: logPath, contents: nil) }
        if let h = FileHandle(forWritingAtPath: logPath) {
            h.seekToEndOfFile()
            h.write(Data("\n=== \(Date()) \(devScript) \(args.joined(separator: " ")) ===\n".utf8))
            task.standardOutput = h
            task.standardError = h
        }

        task.terminationHandler = { finished in
            DispatchQueue.main.async {
                if self.devTask === finished { self.devTask = nil }
                completion?(finished.terminationStatus)
            }
        }
        do { try task.run(); devTask = task }
        catch { transition(.failed, "could not run \(devScript)"); completion?(-1) }
    }

    // MARK: Terminal

    private func openTerm(command: String?) {
        let app = URL(fileURLWithPath: "/Applications/\(terminal).app")
        guard FileManager.default.fileExists(atPath: app.path) else {
            return openTerminalApp(command: command)   // never a dead menu item
        }
        // `open -na` is the only way in: macOS refuses to start the GUI from the
        // CLI binary. `-n` forces a new window when the app is already running.
        var args = ["-na", terminal, "--args", "--working-directory=\(projectDir!)"]
        if let command {
            // exec keeps a usable prompt instead of a window that vanishes.
            args += ["-e", "/bin/zsh", "-lc", "\(command); exec /bin/zsh -l"]
        }
        run("/usr/bin/open", args)
    }

    private func openTerminalApp(command: String?) {
        let body = command.map { "cd \(shellQuote(projectDir)) && \($0)" }
            ?? "cd \(shellQuote(projectDir))"
        let escaped = body.replacingOccurrences(of: "\\", with: "\\\\")
                          .replacingOccurrences(of: "\"", with: "\\\"")
        run("/usr/bin/osascript", ["-e",
            "tell application \"Terminal\" to do script \"\(escaped)\"\n"
          + "tell application \"Terminal\" to activate"])
    }

    private func run(_ exe: String, _ args: [String]) {
        let t = Process()
        t.executableURL = URL(fileURLWithPath: exe)
        t.arguments = args
        try? t.run()
    }

    // MARK: Polling

    private func startPolling() {
        pollTimer?.invalidate()
        let t = Timer(timeInterval: 3, repeats: true) { [weak self] _ in self?.poll() }
        RunLoop.main.add(t, forMode: .common)
        pollTimer = t
    }

    /// Report which services answer. A lenient probe counts any HTTP response —
    /// a 404 from Vite still proves it is listening; a strict one needs a 2xx.
    private func probe(_ done: @escaping (_ up: [String], _ down: [String]) -> Void) {
        let group = DispatchGroup()
        let lock = NSLock()
        var up: [String] = [], down: [String] = []

        for service in services {
            group.enter()
            probeSession.dataTask(with: service.url) { _, response, _ in
                let http = response as? HTTPURLResponse
                let ok = service.strict
                    ? (200...299).contains(http?.statusCode ?? 0)
                    : http != nil
                lock.lock()
                if ok { up.append(service.name) } else { down.append(service.name) }
                lock.unlock()
                group.leave()
            }.resume()
        }
        group.notify(queue: .main) { done(up, down) }
    }

    private func poll() {
        guard !terminating else { return }
        probe { up, down in
            guard !self.terminating else { return }

            if down.isEmpty {
                let wasRunning = self.state == .running
                self.transition(.running, "running · \(primaryURL.host ?? ""):\(primaryURL.port ?? 80)")
                if !wasRunning { self.onBecameHealthy() }
            } else if !up.isEmpty {
                self.transition(.partial, "\(down.joined(separator: ", ")) down")
            } else {
                switch self.state {
                case .starting:
                    if Date().timeIntervalSince(self.startedAt) > startupTimeout {
                        self.transition(.failed, "start timed out — see View Logs")
                    }
                case .stopping:
                    if self.devTask == nil { self.transition(.stopped, "stopped") }
                case .stopped, .failed:
                    break                      // sticky: keep the error message
                default:
                    self.transition(.stopped, "stopped")
                }
            }
        }
    }

    private func onBecameHealthy() {
        guard !openedThisRun else { return }
        openedThisRun = true
        if UserDefaults.standard.bool(forKey: openBrowserAtLaunchKey) {
            NSWorkspace.shared.open(primaryURL)
        }
    }
}

let app = NSApplication.shared
let launcher = Launcher()
app.delegate = launcher
app.setActivationPolicy(.accessory)
app.run()
