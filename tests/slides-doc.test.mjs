import test from "node:test"
import assert from "node:assert/strict"
import * as Y from "yjs"
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness"
import { newSlidesBytes, slidesText, slidesKey, isSlidesName, createSlide, createTextElement, createImageElement, slideElements, setSlideCursor, getSlideCursors, SLIDES_FIELD } from "../src/lib/slidesDoc.ts"
import { applyTextEdit, cursorColor } from "../src/lib/collabCore.ts"

const exchange = (a, b) => {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), "remote")
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)), "remote")
}

test("새 슬라이드 파일을 두 명이 동시에 열어도 슬라이드는 한 장(제목 글상자 1개)", () => {
  const bytes = newSlidesBytes()
  const a = new Y.Doc(); const b = new Y.Doc()
  Y.applyUpdate(a, bytes, "seed"); Y.applyUpdate(b, bytes, "seed")
  exchange(a, b)
  assert.equal(a.getArray(SLIDES_FIELD).length, 1)
  assert.equal(slideElements(a.getArray(SLIDES_FIELD).get(0)).length, 1)
  assert.equal(slidesKey(a), slidesKey(b))
})

test("동시에 슬라이드 추가·글상자 이동·글자 수정을 해도 수렴하고, 검색용 글자는 슬라이드별로 나뉜다", () => {
  const bytes = newSlidesBytes()
  const a = new Y.Doc(); const b = new Y.Doc()
  Y.applyUpdate(a, bytes, "seed"); Y.applyUpdate(b, bytes, "seed")
  a.getArray(SLIDES_FIELD).push([createSlide()])
  const titleB = slideElements(b.getArray(SLIDES_FIELD).get(0)).get(0)
  titleB.set("x", 20)
  const ytext = titleB.get("text")
  applyTextEdit(b, ytext.toString(), "중간발표", [], ytext)
  exchange(a, b)
  const secondA = a.getArray(SLIDES_FIELD).get(1)
  slideElements(secondA).push([createTextElement("A가 쓴 글")])
  exchange(a, b)
  assert.equal(slidesKey(a), slidesKey(b))
  assert.equal(slidesText(a), "[1]\n중간발표\n[2]\nA가 쓴 글")
  assert.equal(slideElements(a.getArray(SLIDES_FIELD).get(0)).get(0).get("x"), 20)
})

test("위치만 바꿔도 저장 비교값이 바뀌고, 파일 이름으로 슬라이드를 구분", () => {
  const d = new Y.Doc(); Y.applyUpdate(d, newSlidesBytes(), "seed")
  const before = slidesKey(d)
  slideElements(d.getArray(SLIDES_FIELD).get(0)).get(0).set("y", 50)
  assert.notEqual(slidesKey(d), before)
  assert.equal(isSlidesName("발표.slides"), true)
  assert.equal(isSlidesName("발표.pptx"), false)
})

test("이미지는 원래 비율로 가운데에, 너무 길면 높이 80%에 맞추고, 글자 추출에는 들어가지 않음", () => {
  const d = new Y.Doc(); Y.applyUpdate(d, newSlidesBytes(), "seed")
  const before = slidesText(d)
  const elements = slideElements(d.getArray(SLIDES_FIELD).get(0))
  elements.push([createImageElement(7, 1600, 900), createImageElement(8, 300, 900)]) // 넓은 사진, 세로로 긴 사진
  const [wide, tall] = elements.toArray().slice(-2)
  assert.deepEqual([wide.get("type"), wide.get("w"), wide.get("h"), wide.get("x"), wide.get("y"), wide.get("versionId")], ["image", 40, 40, 30, 30, 7])
  assert.equal(tall.get("h"), 80)
  assert.ok(Math.abs(tall.get("w") * 16 / 9 * 3 - 80) < 1e-9) // 화면에서 높이 = 폭의 3배
  assert.equal(slidesText(d), before)
})

test("슬라이드 선택 요소·글상자 커서 awareness 동기화 및 동시 수정 시 상대 위치 보정", () => {
  const bytes = newSlidesBytes()
  const docA = new Y.Doc()
  const docB = new Y.Doc()
  Y.applyUpdate(docA, bytes, "seed")
  Y.applyUpdate(docB, bytes, "seed")

  const awA = new Awareness(docA)
  const awB = new Awareness(docB)
  try {
    awA.setLocalState({ user: { name: "김하나", color: cursorColor("user-a") } })
    awB.setLocalState({ user: { name: "이두리", color: cursorColor("user-b") } })

    const syncAw = (from, to) => {
      const update = encodeAwarenessUpdate(from, [...from.getStates().keys()])
      applyAwarenessUpdate(to, update, "remote")
    }

    const slide0 = docA.getArray(SLIDES_FIELD).get(0)
    const slideId = slide0.get("id")
    const el0 = slideElements(slide0).get(0)
    const elId = el0.get("id")

    // 1. 요소 선택만 공유
    setSlideCursor(docA, awA, { slideId, elementId: elId, editing: false })
    syncAw(awA, awB)
    let cursorsOnB = getSlideCursors(docB, awB)
    assert.equal(cursorsOnB.length, 1)
    assert.equal(cursorsOnB[0].user.name, "김하나")
    assert.equal(cursorsOnB[0].slideId, slideId)
    assert.equal(cursorsOnB[0].elementId, elId)
    assert.equal(cursorsOnB[0].editing, false)
    assert.equal(cursorsOnB[0].anchor, null)
    assert.equal(cursorsOnB[0].head, null)

    // 2. 글상자 편집 커서 공유 후, 상대방이 앞쪽에 텍스트를 삽입해도 Y.RelativePosition으로 커서 위치 보정
    setSlideCursor(docA, awA, { slideId, elementId: elId, editing: true, anchor: 2, head: 5 })
    syncAw(awA, awB)
    cursorsOnB = getSlideCursors(docB, awB)
    assert.equal(cursorsOnB.length, 1)
    assert.equal(cursorsOnB[0].editing, true)
    assert.equal(cursorsOnB[0].anchor, 2)
    assert.equal(cursorsOnB[0].head, 5)

    const ytextB = slideElements(docB.getArray(SLIDES_FIELD).get(0)).get(0).get("text")
    ytextB.insert(0, "앞에 ")
    cursorsOnB = getSlideCursors(docB, awB)
    assert.equal(cursorsOnB[0].anchor, 5)
    assert.equal(cursorsOnB[0].head, 8)

    // 3. 커서 해제 시 목록에서 제거
    setSlideCursor(docA, awA, null)
    syncAw(awA, awB)
    assert.equal(getSlideCursors(docB, awB).length, 0)
  } finally {
    awA.destroy()
    awB.destroy()
  }
})
