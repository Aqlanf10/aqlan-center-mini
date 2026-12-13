import { describe, expect, it, vi } from "vitest";
import { MINI_FRONTAL_DRAFTS_KEY, prepareMiniFrontalDraft } from "../lib/mini-ortho-frontal-draft";
import type { DbClient } from "../lib/db";
const scope = { patientId: 2, caseId: 9 };
const row = { id: 5, patientId: 2, orthoCaseId: 9, kind: "photo", photoView: "extraoral_frontal",
  photoStage: "initial", mimeType: "image/jpeg", width: 400, height: 200, removedAt: null };
const input = { documentId: 5, stage: "T0", view: "extraoral_frontal",
  landmarks: { Tr:{x:.5,y:.1}, G:{x:.5,y:.3}, Sn:{x:.5,y:.5}, MeS:{x:.5,y:.7} } };
const fixture = (rows: unknown[]) => {
  const query = vi.fn().mockResolvedValue({ rows });
  return { query, client: { query: query as unknown as DbClient["query"] } };
};
describe("Mini frontal append command", () => {
  it("locks the exact registered photo and appends only a computed draft", async () => {
    const prior = { id: "older", documentId: 8 };
    const current = { [MINI_FRONTAL_DRAFTS_KEY]: [prior], analyses: [{ id: "old-ceph" }] };
    const { client, query } = fixture([row]);
    const saved = await prepareMiniFrontalDraft(client, scope, current, {...input, approvalStatus:"approved", imageWidth:1});
    expect(query).toHaveBeenCalledWith(expect.stringContaining("FOR SHARE"), [5,2,9]);
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error(saved.code);
    const drafts = saved.orthoCoreCase[MINI_FRONTAL_DRAFTS_KEY];
    expect(drafts).toHaveLength(2);
    expect(drafts[1]).toEqual(prior);
    expect(drafts[0]).toMatchObject({ documentId:5, stage:"T0", status:"draft", imageWidth:400,
      metrics:expect.arrayContaining([expect.objectContaining({key:"FACIAL_UPPER_THIRD",value:33.3})]) });
    expect(drafts[0]).not.toHaveProperty("approvalStatus");
    expect(saved.orthoCoreCase).toMatchObject({ analyses: current.analyses });
  });
  it("won't append to another case or reinterpret a removed source", async () => {
    for (const rejected of [[], [{...row,orthoCaseId:10}], [{...row,removedAt:"synthetic"}]]) {
      const { client } = fixture(rejected);
      await expect(prepareMiniFrontalDraft(client,scope,{},input)).resolves.toMatchObject({ok:false,status:404});
    }
  });
  it("does not replace history when the case reaches its cap", async () => {
    const { client } = fixture([row]);
    const current = { [MINI_FRONTAL_DRAFTS_KEY]: Array.from({ length:64 }, (_,i)=>({id:String(i)})) };
    await expect(prepareMiniFrontalDraft(client,scope,current,input)).resolves.toMatchObject({ok:false,code:"FRONTAL_DRAFT_LIMIT"});
    expect(current[MINI_FRONTAL_DRAFTS_KEY]).toHaveLength(64);
  });
});
