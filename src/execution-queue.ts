// Bounded private capability execution queue, separate from the public mission journal.
type Job={id:string;capability:string;input:string;state:"queued"|"running"|"completed"|"failed";expires:number;lease?:string;leaseUntil?:number;result?:string};
type Tx={get<T>(key:string):Promise<T|undefined>;put<T>(key:string,value:T):Promise<void>;delete(key:string):Promise<unknown>;setAlarm(at:number):Promise<void>};
type Store=Tx&{transaction<T>(fn:(tx:Tx)=>Promise<T>):Promise<T>};
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
export class ExecutionQueue {
 constructor(private readonly state:{storage:Store}){}
 async alarm(){await this.state.storage.transaction(async tx=>{const j=await tx.get<Job>("job");if(j&&j.expires<=Date.now())await tx.delete("job");else if(j)await tx.setAlarm(j.expires);});}
 async fetch(req:Request):Promise<Response>{
  const path=new URL(req.url).pathname;
  const body=req.method==="POST"?await req.json().catch(()=>null) as Record<string,unknown>|null:null;
  return this.state.storage.transaction(async tx=>{
   const now=Date.now();
   let j=await tx.get<Job>("job");
   if(j&&j.expires<=now){await tx.delete("job");j=undefined;}
   if(path==="/execution-queue/jobs"&&req.method==="POST"){
    const input=body?.input;
    const capability=body?.capability;
    if(typeof input!=="string"||!input.trim()||input.length>2000||typeof capability!=="string"||!/^[a-z][a-z0-9.-]{0,79}$/.test(capability))return reply({error:"invalid_job"},400);
    if(j)return reply({error:"job_slot_occupied"},409);
    const next:Job={id:crypto.randomUUID(),capability,input,state:"queued",expires:now+86400000};
    await tx.put("job",next);await tx.setAlarm(next.expires);
    return reply({id:next.id,state:next.state,capability:next.capability},202);
   }
   if(path==="/execution-queue/claim"&&req.method==="POST"){
    if(!j||!Array.isArray(body?.capabilities)||!body.capabilities.includes(j.capability)||(j.state!=="queued"&&!(j.state==="running"&&(j.leaseUntil??0)<=now)))return reply({state:"empty"});
    j={...j,state:"running",lease:crypto.randomUUID(),leaseUntil:now+1200000};await tx.put("job",j);
    return reply({id:j.id,lease:j.lease,capability:j.capability,input:j.input});
   }
   if(!j)return reply({error:"not_found"},404);
   if(path==="/execution-queue/complete"&&req.method==="POST"){
    if(j.state!=="running"||body?.id!==j.id||body?.lease!==j.lease||(j.leaseUntil??0)<=now)return reply({error:"invalid_lease"},409);
    const result=body?.result;
    if(body?.failed!==true&&(typeof result!=="string"||!result.trim()||result.length>8000))return reply({error:"invalid_result"},400);
    await tx.put("job",{id:j.id,capability:j.capability,input:"",state:body?.failed===true?"failed":"completed",expires:j.expires,...(body?.failed===true?{}:{result:result as string})});
    return reply({accepted:true});
   }
   if(path!=="/execution-queue/jobs/"+j.id)return reply({error:"not_found"},404);
   if(req.method==="GET")return reply({id:j.id,state:j.state,capability:j.capability,...(j.state==="completed"?{result:j.result}:{})});
   if(req.method==="DELETE"){await tx.delete("job");return reply({deleted:true});}
   return reply({error:"method_not_allowed"},405);
  });
 }
}
export async function authorizeExecutionQueue(req:Request,env:{EXECUTION_QUEUE_CLIENT_TOKEN?:string;EXECUTION_QUEUE_RUNNER_TOKEN?:string}):Promise<boolean>{
 const path=new URL(req.url).pathname;
 const runner=path==="/execution-queue/claim"||path==="/execution-queue/complete";
 const expected=runner?env.EXECUTION_QUEUE_RUNNER_TOKEN:env.EXECUTION_QUEUE_CLIENT_TOKEN;
 if(!expected||expected.length<32||env.EXECUTION_QUEUE_CLIENT_TOKEN===env.EXECUTION_QUEUE_RUNNER_TOKEN)return false;
 const encoder=new TextEncoder();
 const a=new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(req.headers.get("authorization")??"")));
 const b=new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode("Bearer "+expected)));
 let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]!^b[i]!;
 return diff===0;
}
