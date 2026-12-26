import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openBackupTimestampFixture } from "./_backup-timestamp-fixture";
import { loadMigrationFiles, migrate } from "../../lib/migrations";
import { OWNER_USER_TRASH_GUARD_MIGRATION } from "../../lib/owner-user-trash-schema";
import { moveEntityToOwnerTrash, previewOwnerTrashImpact, restoreEntityFromOwnerTrash } from "../../lib/owner-trash-service";
import { sqlExcludeTrashedUser } from "../../lib/owner-hr-trash-sql";
import type { SessionPayload } from "../../lib/auth";

let fixture: Awaited<ReturnType<typeof openBackupTimestampFixture>>;
let owner: SessionPayload;
let userId: number;
let activeUserId: number;
const actor = "synthetic-archive-owner";
beforeAll(async () => {
  fixture = await openBackupTimestampFixture({...process.env});
  const files = await loadMigrationFiles();
  expect(files.find(file => file.version === OWNER_USER_TRASH_GUARD_MIGRATION.version)).toMatchObject(OWNER_USER_TRASH_GUARD_MIGRATION);
  await migrate(fixture.source,{apply:true,files});
  const {rows:[ownerRow]} = await fixture.source.query("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES($1,'Owner test','synthetic','admin',true) RETURNING id",[actor]);
  owner={userId:ownerRow.id,username:actor,role:"admin",expiresAt:Date.now()+3_600_000,credentialVersion:"synthetic"};
  for (const [name,active] of [["synthetic-unused",false],["synthetic-active",true]] as const) {
    const {rows:[r]}=await fixture.source.query("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES($1,'Unused test','synthetic','assistant',$2) RETURNING id",[name,active]);
    if(active)activeUserId=r.id;else userId=r.id;
  }
},60000);
afterAll(async()=>{await fixture?.close()});
describe.sequential("PG18 owner user trash guard",()=>{
  it("trashes only a disabled unused account; concurrent activation begun before commit cannot resurrect it",async()=>{
    const pool=fixture.source;
    const other=new Client({connectionString:pool.options.connectionString,ssl:false,statement_timeout:15000});
    await other.connect();
    const client=await pool.connect();
    let pending:Promise<unknown>|null=null;
    try {
      const preview=await previewOwnerTrashImpact(client,"user",userId,owner.userId);
      expect(preview.eligible).toBe(true);
      expect((await previewOwnerTrashImpact(client,"user",activeUserId,owner.userId)).eligible).toBe(false);
      await client.query("BEGIN");
      const move=await moveEntityToOwnerTrash(client,owner,{entityKind:"user",entityId:userId,version:preview.version!,reason:"synthetic valid archive"});
      const outcome=other.query("UPDATE users SET is_active=TRUE WHERE id=$1",[userId]).then(()=>({ok:true}),e=>({ok:false,code:e.code}));
      pending=outcome;
      const pid=(await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      let blocked=false;
      for(let i=0;i<100;i++){
        const q=await client.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>$1 AND $1=ANY(pg_blocking_pids(pid))) AS blocked",[pid]);
        if(q.rows[0].blocked){blocked=true;break;}
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      expect(blocked).toBe(true);
      await client.query("COMMIT");
      expect(await outcome).toEqual({ok:false,code:"23514"});
      expect((await client.query("SELECT id,is_active FROM users WHERE id=$1",[userId])).rows).toEqual([{id:userId,is_active:false}]);
      expect((await client.query(`SELECT id FROM users u WHERE id=$1 AND ${sqlExcludeTrashedUser("u.id")}`,[userId])).rowCount).toBe(0);
      await expect(client.query("INSERT INTO hr_staff(full_name,user_id) VALUES('Synthetic', $1)",[userId])).rejects.toMatchObject({code:"23514"});
      await expect(client.query("DELETE FROM users WHERE id=$1",[userId])).rejects.toMatchObject({code:"23514"});
      await expect(client.query("INSERT INTO users(username,display_name,password_hash,role) VALUES('synthetic-unused','Duplicate','synthetic','assistant')")).rejects.toMatchObject({code:"23505"});
      await client.query("BEGIN");
      await restoreEntityFromOwnerTrash(client,owner,{trashId:move.trashId,reason:"synthetic restore"});
      await client.query("COMMIT");
      expect((await client.query(`SELECT id,is_active FROM users u WHERE id=$1 AND ${sqlExcludeTrashedUser("u.id")}`,[userId])).rows).toEqual([{id:userId,is_active:false}]);
    } finally {await client.query("ROLLBACK").catch(()=>{});await pending?.catch(()=>{});client.release();await other.end();}
  },30000);
  it("rejects reactivation and HR linkage from a transaction whose repeatable-read snapshot predates the archive",async()=>{
    const pool=fixture.source;
    const {rows:[r]}=await pool.query("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES('synthetic-repeatable','Unique repeatable fixture','synthetic','assistant',false) RETURNING id");
    const staleActivation=new Client({connectionString:pool.options.connectionString,ssl:false,statement_timeout:15000});
    const staleLink=new Client({connectionString:pool.options.connectionString,ssl:false,statement_timeout:15000});
    await Promise.all([staleActivation.connect(),staleLink.connect()]);
    const client=await pool.connect();
    try {
      for(const writer of [staleActivation,staleLink]){
        await writer.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        expect((await writer.query("SELECT is_active FROM users WHERE id=$1",[r.id])).rows).toEqual([{is_active:false}]);
      }
      await client.query("BEGIN");
      const preview=await previewOwnerTrashImpact(client,"user",r.id,owner.userId);
      expect(preview.eligible).toBe(true);
      const move=await moveEntityToOwnerTrash(client,owner,{entityKind:"user",entityId:r.id,version:preview.version!,reason:"synthetic repeatable archive"});
      await client.query("COMMIT");
      await expect(staleActivation.query("UPDATE users SET is_active=TRUE WHERE id=$1",[r.id])).rejects.toMatchObject({code:"40001"});
      await expect(staleLink.query("INSERT INTO hr_staff(full_name,user_id) VALUES('Synthetic stale link', $1)",[r.id])).rejects.toMatchObject({code:"40001"});
      expect((await client.query("SELECT is_active FROM users WHERE id=$1",[r.id])).rows).toEqual([{is_active:false}]);
      expect((await client.query("SELECT id FROM hr_staff WHERE user_id=$1",[r.id])).rowCount).toBe(0);
      await client.query("BEGIN");
      await restoreEntityFromOwnerTrash(client,owner,{trashId:move.trashId,reason:"synthetic repeatable restore"});
      await client.query("COMMIT");
      expect((await client.query("SELECT is_active FROM users WHERE id=$1",[r.id])).rows).toEqual([{is_active:false}]);
    }finally{
      await client.query("ROLLBACK").catch(()=>{});client.release();
      await Promise.all([staleActivation.end(),staleLink.end()]);
    }
  },30000);
  it("keeps expired accounts disabled, hidden, and physically intact",async()=>{
    const client=await fixture.source.connect();
    try {
      const {rows:[r]}=await client.query("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES('synthetic-expired','Unique expiry fixture','synthetic','assistant',false) RETURNING id");
      const preview=await previewOwnerTrashImpact(client,"user",r.id,owner.userId);
      const at=new Date("2026-01-01T00:00:00Z");
      await client.query("BEGIN");
      const stored=await moveEntityToOwnerTrash(client,owner,{entityKind:"user",entityId:r.id,version:preview.version!,reason:"synthetic archive window"},at);
      await client.query("COMMIT");
      await client.query("BEGIN");
      await expect(restoreEntityFromOwnerTrash(client,owner,{trashId:stored.trashId,reason:"synthetic expired restore"},new Date(stored.expiresAt))).rejects.toMatchObject({code:"restore_window_expired"});
      await client.query("ROLLBACK");
      expect((await client.query("SELECT id,username,is_active FROM users WHERE id=$1",[r.id])).rows).toEqual([{id:r.id,username:"synthetic-expired",is_active:false}]);
      expect((await client.query(`SELECT id FROM users u WHERE id=$1 AND ${sqlExcludeTrashedUser("u.id")}`,[r.id])).rowCount).toBe(0);
    } finally {await client.query("ROLLBACK").catch(()=>{});client.release();}
  },30000);
});
