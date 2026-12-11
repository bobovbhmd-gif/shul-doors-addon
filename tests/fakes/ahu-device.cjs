// Pretend Siemens Climatix air handler on Modbus TCP (made up readings), holding registers only, for tests.
// Values are reading x10, matching the confirmed register map.
const net=require("net");const port=+process.argv[2]||1502;
const regs=new Array(3001).fill(0);
const set=(a,v)=>regs[a]=((v%65536)+65536)%65536;
set(100,585);            // supply air 58.5
set(417,724);            // return air 72.4
set(442,681);            // ambient 68.1
set(422,415);            // outside 41.5
set(646,603);set(647,601); // coil 60.3
set(1005,382);           // ambient RH 38.2%
set(670,2026);set(671,12);set(672,11);set(673,12);set(674,29);set(675,5); // clock
set(215,5);              // 5 active bands
const bands=[[3,0,1],[12,0,0],[19,0,0],[16,0,1],[20,0,0]];
bands.forEach((b,i)=>{set(216+i*3,b[0]);set(216+i*3+1,b[1]);set(216+i*3+2,b[2]);});
// leave an open-sensor fault example at return-air-RH-ish reg to prove fault handling elsewhere
set(300,65496);          // -40 fault (a mirror reg, not read in summary)
net.createServer(sock=>{
 let buf=Buffer.alloc(0);
 sock.on("data",d=>{buf=Buffer.concat([buf,d]);
  while(buf.length>=12){const len=buf.readUInt16BE(4);if(buf.length<6+len)break;
   const tid=buf.readUInt16BE(0),uid=buf[6],fn=buf[7];
   const start=buf.readUInt16BE(8),cnt=buf.readUInt16BE(10);buf=buf.subarray(6+len);
   if(fn===3){const body=Buffer.alloc(1+cnt*2);body[0]=cnt*2;for(let i=0;i<cnt;i++)body.writeUInt16BE(regs[start+i]||0,1+i*2);
    const h=Buffer.alloc(8);h.writeUInt16BE(tid,0);h.writeUInt16BE(0,2);h.writeUInt16BE(2+body.length,4);h[6]=uid;h[7]=3;
    sock.write(Buffer.concat([h,body]));}
  }});
}).listen(port,"127.0.0.1",()=>console.log("fake ahu on",port));
