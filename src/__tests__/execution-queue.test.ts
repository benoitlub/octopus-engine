import { describe,it,expect } from "vitest";
import {ExecutionQueue,authorizeExecutionQueue} from "../execution-queue.js";
function queue(){
 const data=new Map<string,unknown>();
 const store={
  async get<T>(key:string){return data.get(key) as T|undefined},
  async put<T>(key:string,v:T){data.set(key,v)},
  async delete(key:string){data.delete(key)},
  async setAlarm(_at:number){},
  async transaction<T>(fn:(tx:any)=>Promise<T>){return fn(store)}
 };
 return new ExecutionQueue({storage:store});
}
const req=(path:string,method="GET",body?:unknown)=>new Request("https://test.invalid/execution-queue/"+path,{method,...(body===undefined?{}:{body:JSON.stringify(body)})});
describe("private capability execution queue",()=>{
 it("requires distinct credentials and roles",async()=>{
 const client="c".repeat(32),runner="r".repeat(32),env={EXECUTION_QUEUE_CLIENT_TOKEN:client,EXECUTION_QUEUE_RUNNER_TOKEN:runner};
 const auth=(path:string,token:string)=>authorizeExecutionQueue(new Request("https://test.invalid/execution-queue/"+path,{headers:{authorization:"Bearer "+token}}),env);
 expect(await auth("jobs",client)).toBe(true);
 expect(await auth("claim",client)).toBe(false);
 expect(await auth("complete",runner)).toBe(true);
 expect(await auth("jobs",runner)).toBe(false);
 expect(await authorizeExecutionQueue(req("jobs"),{})).toBe(false);
 });
 it("queues, claims, rejects invalid lease, returns and deletes actual result",async()=>{
 const q=queue();const create=await q.fetch(req("jobs","POST",{capability:"text.generate",input:"synthetic test"}));expect(create.status).toBe(202);
 const j=await create.json() as any;
 expect((await q.fetch(req("jobs","POST",{capability:"text.generate",input:"second"}))).status).toBe(409);
 expect(await (await q.fetch(req("claim","POST",{capabilities:["scene.render"]}))).json()).toEqual({state:"empty"});
 const claim=await (await q.fetch(req("claim","POST",{capabilities:["text.generate"]}))).json() as any;
 expect(claim.input).toBe("synthetic test");
 expect((await q.fetch(req("complete","POST",{id:j.id,lease:"wrong",result:"bad"}))).status).toBe(409);
 expect((await q.fetch(req("complete","POST",{id:j.id,lease:claim.lease,result:"synthetic result"}))).status).toBe(200);
 const result=await (await q.fetch(req("jobs/"+j.id))).json() as any;
 expect(result).toMatchObject({state:"completed",capability:"text.generate",result:"synthetic result"});
 expect(result.input).toBeUndefined();
 expect((await q.fetch(req("jobs/"+j.id,"DELETE"))).status).toBe(200);
 expect((await q.fetch(req("jobs/"+j.id))).status).toBe(404);
 });
});
