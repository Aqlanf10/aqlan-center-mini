import {randomUUID} from "node:crypto";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {gzipSync} from "node:zlib";
import {setTimeout as delay} from "node:timers/promises";
import {Client,Pool} from "pg";
import {migrate} from "../../lib/migrations";
import {fullBackupBlocks} from "../../lib/fullBackup";
import {stagedRestore} from "../../lib/restore/staging";
import {backupSqlLines} from "../../lib/db";
import assert from "node:assert/strict";

export interface RestoredSupplierServers {
  restoredOrigin:string; previousOrigin:string; restoredPool:Pool;
  bind: (id:number)=>Promise<void>; prepare:()=>Promise<void>;
}
/** A real full archive, previous and candidate processes, independent authority,
 * and a fresh database whose imported account and passwords match the source. */
export async function withRestoredSupplierServers<T>(input:{
  shared:Client; sourceUrl:URL; proofUrl:URL; env:NodeJS.ProcessEnv; origin:string; directory:string;
  proposals:string[]; previous:string;
}, work:(servers:RestoredSupplierServers)=>Promise<T>){
  const {shared,sourceUrl,env}=input;
  assert.equal(sourceUrl.hostname,"127.0.0.1");
  assert.match(sourceUrl.pathname,/^\/aqlan_staff_http_[a-f0-9]{32}$/);
  const name="aqlan_backup_precision_"+randomUUID().replaceAll("-","");
  const url=new URL(sourceUrl);url.pathname="/"+name;
  const source=new Pool({connectionString:sourceUrl.href,ssl:false,max:1}), target=new Pool({connectionString:url.href,ssl:false,max:2});
  let oid:string|undefined;
  const servers:ReturnType<typeof spawn>[]=[];
  const operator=async(command:"prepare"|"bind",id?:number)=>{
    execFileSync(process.execPath,["scripts/inventory-target-rehearsal.mjs",command,...(id?[String(id)]:[])],{
      env:{...env,INVENTORY_PROOF_BOOTSTRAP_URL:input.proofUrl.href,INVENTORY_REHEARSAL_TARGET_URL:url.href},stdio:"pipe",
    });
  };
  async function start(binary:string,port:number,gated:boolean){
    const origin="http://127.0.0.1:"+port;
    const child=spawn(process.execPath,[join(binary,"server.js")],{cwd:binary,stdio:"ignore",env:{...env,PORT:String(port),APP_ORIGIN:origin,
      DATABASE_URL:url.href,TEST_DATABASE_URL:url.href,INVENTORY_INTEGRATION_ENABLED:gated?"true":"false",INVENTORY_TARGET_REHEARSAL:gated?"local-synthetic":undefined}});
    servers.push(child);
    for(let attempt=0;attempt<150;attempt++){
      if(child.exitCode!==null||child.signalCode!==null)throw new Error("Supplier verification binary exited");
      if((await fetch(origin+"/api/ping").catch(()=>null))?.ok)return origin;
      await delay(200);
    }
    throw new Error("Supplier verification server timeout");
  }
  try{
    await shared.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    oid=(await shared.query("SELECT oid::text FROM pg_database WHERE datname=$1",[name])).rows[0].oid;
    await migrate(target,{apply:true});
    for(const sql of input.proposals)await target.query(sql);
    const archive=join(input.directory,"supplier.tar.gz");
    const sqlPath=join(input.directory,"supplier.sql");
    const sourceConnection=await source.connect();
    try{
      const sql:string[]=[];for await(const b of backupSqlLines(sourceConnection))sql.push(b);
      await writeFile(sqlPath,sql.join(""));
      const data:Uint8Array[]=[];
      for await(const b of fullBackupBlocks({source:sourceConnection,readDocument:async()=>{throw new Error("Unexpected documents");}}))data.push(b);
      await writeFile(archive,gzipSync(Buffer.concat(data)));
    }finally{sourceConnection.release();}
    const restore=(local:URL,path:string)=>stagedRestore({archivePath:archive,targetUrl:local.href,stagingDir:join(input.directory,path),allowNonEmptyTarget:true});
    const result=await restore(url,"restored-documents");assert.ok(result.ok,result.errors.join(", "));
    const tables=["inventory_supplier_intents","inventory_supplier_intent_rejections","inventory_command_bindings",
      "inventory_command_retirements","inventory_operations","supplier_invoices","supplier_invoice_postings","supplier_invoice_number_claims",
      "supplier_invoice_payable_links","inventory_supplier_documents","expenses","payables","expense_payable_allocations",
      "payable_adjustments","inventory_movements","inventory_movement_allocations","stock_lots","custody_usage_events"];
    for(const table of tables){
      // PostgreSQL assigns a fresh creating transaction ID when the binding is restored.
      const fields=table==="inventory_command_bindings"?"to_jsonb(t)-'created_xid'":"to_jsonb(t)";
      const query=`SELECT ${fields} row FROM public.${table} t ORDER BY (${fields})::text`;
      assert.deepEqual((await target.query(query)).rows,(await source.query(query)).rows,table);
    }
    assert.equal((await target.query("SELECT count(*)::int n FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) entry WHERE s.setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database()) AND split_part(entry,'=',1)='aqlan.inventory_target'")).rows[0].n,0);
    const candidate=resolve(".next/standalone"),previous=resolve(input.previous);
    assert.notEqual((await readFile(join(candidate,".next/BUILD_ID"),"utf8")).trim(),(await readFile(join(previous,".next/BUILD_ID"),"utf8")).trim());
    const base=Number(new URL(input.origin).port);
    const restoredOrigin=await start(candidate,base+1,true),previousOrigin=await start(previous,base+2,false);
    const out=await work({restoredOrigin,previousOrigin,restoredPool:target,prepare:()=>operator("prepare"),bind:id=>operator("bind",id)});
    await assert.rejects(restore(url,"held-documents"),/INVENTORY_TARGET_RESTORE_HELD/);
    assert.throws(()=>execFileSync(process.execPath,["scripts/restore.mjs",sqlPath],{env:{...process.env,NODE_ENV:"test",DATABASE_URL:url.href},stdio:"pipe"}),/INVENTORY_TARGET_RESTORE_HELD/);
    return out;
  }finally{
    for(const server of servers.reverse())if(server.exitCode===null && server.signalCode===null){
      const exited=once(server,"exit"); server.kill("SIGTERM");const stop=setTimeout(()=>server.kill("SIGKILL"),4000);
      try{await exited;}finally{clearTimeout(stop);}
    }
    await target.end();await source.end();
    if(oid && (await shared.query("SELECT oid::text FROM pg_database WHERE datname=$1",[name])).rows[0]?.oid===oid)
      await shared.query(`DROP DATABASE "${name}"`);
  }
}
