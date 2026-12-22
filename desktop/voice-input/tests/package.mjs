import {test} from "node:test"
import assert from "node:assert/strict"
import {readFileSync,existsSync} from "node:fs"
import {resolve} from "node:path"
const base=resolve(process.argv[2])
test("offline payload contains a complete native engine",()=>{
for(const file of ["aaw-voice.exe","onnxruntime.dll","sherpa-onnx-c-api.dll","senseready/model.int8.onnx","senseready/tokens.txt"]){
assert.ok(existsSync(resolve(base,file)),file)
}
})
