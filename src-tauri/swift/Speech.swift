// On-device speech recognition bridge for PTE Sprint.
//
// Engines (both fully on-device; audio never leaves the Mac):
//   - macOS 26+: SpeechAnalyzer + SpeechTranscriber. The English model is downloaded by the OS on request
//     (`pte_speech_prepare`), no Speech authorization prompt is needed.
//   - macOS 12–15: SFSpeechRecognizer with requiresOnDeviceRecognition. Needs user authorization and an
//     installed on-device model; we never fall back to server recognition.
//
// Exposed to Rust as C symbols returning malloc'd JSON strings (free with pte_speech_free).
// Calls block the calling thread — Rust invokes them on a blocking worker thread.
import AVFoundation
import Foundation
import Speech

private func json(_ obj: [String: Any]) -> UnsafeMutablePointer<CChar>? {
    let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{\"error\":\"json\"}".utf8)
    return strdup(String(decoding: data, as: UTF8.self))
}

/// Run an async closure to completion from a synchronous C entry point.
private func blocking(timeout: TimeInterval, _ body: @escaping @Sendable () async -> [String: Any]) -> [String: Any] {
    let sem = DispatchSemaphore(value: 0)
    let box = ResultBox()
    let task = Task.detached {
        box.value = await body()
        sem.signal()
    }
    if sem.wait(timeout: .now() + timeout) == .timedOut {
        task.cancel()
        return ["error": "timeout"]
    }
    return box.value ?? ["error": "no_result"]
}

private final class ResultBox: @unchecked Sendable { var value: [String: Any]? }

private func authName(_ s: SFSpeechRecognizerAuthorizationStatus) -> String {
    switch s {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "unknown"
    }
}

private func hasUsageString() -> Bool {
    Bundle.main.object(forInfoDictionaryKey: "NSSpeechRecognitionUsageDescription") != nil
}

// MARK: - macOS 26+ SpeechAnalyzer engine

@available(macOS 26.0, *)
private enum Analyzer {
    static func transcriber(_ locale: Locale) -> SpeechTranscriber {
        SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [],
                          attributeOptions: [.transcriptionConfidence, .audioTimeRange])
    }

    static func resolve(_ id: String) async -> Locale? {
        await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: id))
    }

    static func status(_ id: String) async -> [String: Any] {
        guard SpeechTranscriber.isAvailable, let locale = await resolve(id) else {
            return ["engine": "speech-analyzer", "available": false, "authorization": "authorized", "onDevice": false, "model": "unsupported"]
        }
        let st = await AssetInventory.status(forModules: [transcriber(locale)])
        let model: String
        switch st {
        case .installed: model = "installed"
        case .downloading: model = "downloading"
        case .supported: model = "notInstalled"
        default: model = "unsupported"
        }
        return ["engine": "speech-analyzer", "available": model != "unsupported", "authorization": "authorized",
                "onDevice": model == "installed", "model": model, "locale": locale.identifier]
    }

    static func prepare(_ id: String) async -> [String: Any] {
        guard let locale = await resolve(id) else { return ["error": "locale_unsupported"] }
        do {
            if let req = try await AssetInventory.assetInstallationRequest(supporting: [transcriber(locale)]) {
                try await req.downloadAndInstall()
            }
            return await status(id)
        } catch {
            return ["error": "model_download_failed", "detail": error.localizedDescription]
        }
    }

    static func transcribe(path: String, id: String) async -> [String: Any] {
        guard let locale = await resolve(id) else { return ["error": "locale_unsupported"] }
        let tr = transcriber(locale)
        guard await AssetInventory.status(forModules: [tr]) == .installed else { return ["error": "on_device_unavailable"] }
        do {
            let file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
            let analyzer = SpeechAnalyzer(modules: [tr])
            async let collected: [[String: Any]] = {
                var segs: [[String: Any]] = []
                for try await result in tr.results where result.isFinal {
                    for run in result.text.runs {
                        let word = String(result.text[run.range].characters).trimmingCharacters(in: .whitespaces)
                        if word.isEmpty { continue }
                        let range = run.audioTimeRange
                        segs.append([
                            "w": word,
                            "conf": run.transcriptionConfidence ?? 0,
                            "t": range.map { CMTimeGetSeconds($0.start) } ?? 0,
                            "d": range.map { CMTimeGetSeconds($0.duration) } ?? 0,
                        ])
                    }
                }
                return segs
            }()
            if let last = try await analyzer.analyzeSequence(from: file) {
                try await analyzer.finalizeAndFinish(through: last)
            } else {
                await analyzer.cancelAndFinishNow()
            }
            let segs = try await collected
            let text = segs.compactMap { $0["w"] as? String }.joined(separator: " ")
            return ["text": text, "segments": segs, "onDevice": true, "engine": "speech-analyzer",
                    "locale": locale.identifier, "noSpeech": segs.isEmpty]
        } catch {
            return ["error": "recognition_failed", "detail": error.localizedDescription]
        }
    }
}

// MARK: - Legacy SFSpeechRecognizer engine (macOS 12–15)

private enum Legacy {
    static func status(_ id: String) -> [String: Any] {
        guard hasUsageString() else {
            return ["engine": "sf-speech", "available": false, "authorization": "unknown", "onDevice": false, "reason": "missing_usage_description"]
        }
        let rec = SFSpeechRecognizer(locale: Locale(identifier: id))
        let onDevice = rec?.supportsOnDeviceRecognition ?? false
        return ["engine": "sf-speech", "available": rec?.isAvailable ?? false,
                "authorization": authName(SFSpeechRecognizer.authorizationStatus()), "onDevice": onDevice,
                "model": onDevice ? "installed" : "notInstalled"]
    }

    static func requestAuth() -> [String: Any] {
        guard hasUsageString() else { return ["authorization": "unknown", "reason": "missing_usage_description"] }
        let sem = DispatchSemaphore(value: 0)
        var result = SFSpeechRecognizerAuthorizationStatus.notDetermined
        SFSpeechRecognizer.requestAuthorization { s in result = s; sem.signal() }
        _ = sem.wait(timeout: .now() + 120)
        return ["authorization": authName(result)]
    }

    static func transcribe(path: String, id: String) -> [String: Any] {
        guard hasUsageString() else { return ["error": "missing_usage_description"] }
        guard SFSpeechRecognizer.authorizationStatus() == .authorized else { return ["error": "not_authorized"] }
        guard let rec = SFSpeechRecognizer(locale: Locale(identifier: id)) else { return ["error": "locale_unsupported"] }
        guard rec.supportsOnDeviceRecognition else { return ["error": "on_device_unavailable"] }
        guard rec.isAvailable else { return ["error": "recognizer_unavailable"] }
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        rec.queue = queue
        let req = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = false
        req.taskHint = .dictation
        if #available(macOS 13.0, *) { req.addsPunctuation = false }
        // No contextualStrings: biasing toward the reference text would inflate content scores.
        let sem = DispatchSemaphore(value: 0)
        var out: [String: Any] = ["error": "timeout"]
        var finished = false
        let task = rec.recognitionTask(with: req) { result, error in
            if finished { return }
            if let result = result, result.isFinal {
                let segs: [[String: Any]] = result.bestTranscription.segments.map {
                    ["w": $0.substring, "conf": Double($0.confidence), "t": $0.timestamp, "d": $0.duration]
                }
                out = ["text": result.bestTranscription.formattedString, "segments": segs, "onDevice": true, "engine": "sf-speech"]
                finished = true; sem.signal()
            } else if let error = error as NSError? {
                out = error.code == 1110
                    ? ["text": "", "segments": [], "onDevice": true, "engine": "sf-speech", "noSpeech": true]
                    : ["error": "recognition_failed", "detail": "\(error.domain)#\(error.code): \(error.localizedDescription)"]
                finished = true; sem.signal()
            }
        }
        if sem.wait(timeout: .now() + 60) == .timedOut { task.cancel() }
        return out
    }
}

// MARK: - C entry points

@_cdecl("pte_speech_status")
public func pte_speech_status(_ localeId: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    let id = String(cString: localeId)
    if #available(macOS 26.0, *) { return json(blocking(timeout: 20) { await Analyzer.status(id) }) }
    return json(Legacy.status(id))
}

/// macOS 26+: download the on-device model. Older: request Speech authorization.
@_cdecl("pte_speech_prepare")
public func pte_speech_prepare(_ localeId: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    let id = String(cString: localeId)
    if #available(macOS 26.0, *) { return json(blocking(timeout: 600) { await Analyzer.prepare(id) }) }
    var r = Legacy.requestAuth()
    r.merge(Legacy.status(id)) { a, _ in a }
    return json(r)
}

@_cdecl("pte_speech_transcribe")
public func pte_speech_transcribe(_ pathPtr: UnsafePointer<CChar>, _ localeId: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    let path = String(cString: pathPtr)
    let id = String(cString: localeId)
    if #available(macOS 26.0, *) { return json(blocking(timeout: 90) { await Analyzer.transcribe(path: path, id: id) }) }
    return json(Legacy.transcribe(path: path, id: id))
}

@_cdecl("pte_speech_free")
public func pte_speech_free(_ p: UnsafeMutablePointer<CChar>?) { free(p) }
