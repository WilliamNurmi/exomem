import AVFAudio
import CryptoKit
import Foundation
import Speech

struct Transcript: Encodable {
  let schemaVersion = 1
  let engine = "apple_dictation"
  let audioSHA256: String
  let locale: String
  let text: String
}

func digest(of url: URL) throws -> String {
  let handle = try FileHandle(forReadingFrom: url)
  defer { try? handle.close() }
  var hash = SHA256()
  while let bytes = try handle.read(upToCount: 1 << 20), !bytes.isEmpty {
    hash.update(data: bytes)
  }
  return hash.finalize().map { String(format: "%02x", $0) }.joined()
}

@available(macOS 26.0, *)
func transcribe(_ audioURL: URL, locale identifier: String) async throws {
  guard
    let locale = await DictationTranscriber.supportedLocale(
      equivalentTo: Locale(identifier: identifier))
  else {
    throw NSError(
      domain: "VoiceMemos", code: 1,
      userInfo: [
        NSLocalizedDescriptionKey:
          "Apple Dictation does not support the requested locale on this Mac."
      ])
  }
  let module = DictationTranscriber(locale: locale, preset: .longDictation)
  if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
    try await request.downloadAndInstall()
  }
  let checksum = try digest(of: audioURL)
  let audio = try AVAudioFile(forReading: audioURL)
  let analyzer = SpeechAnalyzer(modules: [module])
  let results = Task {
    var phrases: [String] = []
    for try await result in module.results where result.isFinal {
      let phrase = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
      if !phrase.isEmpty { phrases.append(phrase) }
    }
    return phrases.joined(separator: " ")
  }
  defer { results.cancel() }
  try await analyzer.start(inputAudioFile: audio, finishAfterFile: true)
  let transcript = try await Transcript(
    audioSHA256: checksum, locale: locale.identifier, text: results.value)
  let output = audioURL.appendingPathExtension("apple-speech.json")
  try JSONEncoder().encode(transcript).write(to: output, options: .atomic)
}

do {
  guard CommandLine.arguments.count == 3 else {
    throw NSError(
      domain: "VoiceMemos", code: 2,
      userInfo: [
        NSLocalizedDescriptionKey: "Usage: swift transcribe.swift <copied-audio-file> <locale>"
      ])
  }
  if #available(macOS 26.0, *) {
    try await transcribe(
      URL(fileURLWithPath: CommandLine.arguments[1]), locale: CommandLine.arguments[2])
  } else {
    throw NSError(
      domain: "VoiceMemos", code: 3,
      userInfo: [
        NSLocalizedDescriptionKey: "Apple Dictation transcription requires macOS 26 or later."
      ])
  }
} catch {
  FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
  exit(1)
}
