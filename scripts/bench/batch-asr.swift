import Foundation
setvbuf(stdout, nil, _IONBF, 0)
// usage: batch <list.txt> — each line: id<TAB>wavpath ; prints JSONL
let lines = try! String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8).split(separator: "\n")
let prep = pte_speech_prepare("en-US"); pte_speech_free(prep)
for l in lines {
  let parts = l.split(separator: "\t", maxSplits: 1).map(String.init)
  let r = pte_speech_transcribe(parts[1], "en-US")!
  print("{\"id\":\"\(parts[0])\",\"r\":\(String(cString: r))}")
  pte_speech_free(r)
}
