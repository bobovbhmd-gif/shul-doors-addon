// Pretend Siemens Climatix air handler on Modbus TCP (made up readings), holding registers only, for tests.
// Values are reading x10, matching the confirmed register map.
const net=require("net");const port=+process.argv[2]||1502;
const regs=new Array(10001).fill(0);
const set=(a,v)=>regs[a]=((v%65536)+65536)%65536;
set(100,585);            // supply air 58.5
set(417,724);            // return air 72.4
set(442,538);            // outside ("Ambient" on the unit) 53.8
set(422,646);            // after the coil 64.6
set(646,603);set(647,601); // coil 60.3
set(1005,382);           // ambient RH 38.2%
set(434,249);set(438,420);set(446,513);set(450,292); // room RH, room dew point, outside RH, outside dew point
set(481,3);set(596,900);set(485,730);set(486,650);  // RA Clg StPt 73.0, RA Htg StPt 65.0  // status 3 = Cooling, fan 90.0
// clock: the real New York time, or 6 hours ahead with "ahead" as the 4th argument (like Dec 12)
{const ahead=process.argv[4]==="ahead"?6*3600e3:0;const p={};for(const x of new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",hourCycle:"h23",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"}).formatToParts(new Date(Date.now()+ahead)))p[x.type]=x.value;
 set(670,+p.year);set(671,+p.month);set(672,+p.day);set(673,+p.hour%24);set(674,+p.minute);set(675,+p.second);}
// writes are accepted only on the clock (670..675) and the room setpoints (485, 486); anything else is refused (Modbus error 2). "nowrite" refuses all writes; "ignore" accepts them but changes nothing (display only clock).
const writable=(a,n)=>process.argv[5]!=="nowrite"&&((a>=670&&a+n<=676)||(a>=485&&a+n<=487));
set(215,5);              // 5 active bands
const bands=[[3,0,1],[12,0,0],[19,0,0],[16,0,1],[20,0,0]];
bands.forEach((b,i)=>{set(216+i*3,b[0]);set(216+i*3+1,b[1]);set(216+i*3+2,b[2]);});
// leave an open-sensor fault example at return-air-RH-ish reg to prove fault handling elsewhere
set(300,65496);          // -40 fault (a mirror reg, not read in summary)
set(200,585);            // a mirror of supply air
set(480,720);            // a made up setting that never moves
const coils=new Array(2000).fill(0);coils[122]=1;const dins=new Array(2000).fill(0);dins[7]=1;
// band 1's weekday grid in a made up place (a high holding register, bits Mon..Sun)
set(7000,0b1111111);
// "live": values move the way a running unit's do (supply air and its mirror, one on/off value)
if(process.argv[3]==="live"){let k=0;setInterval(()=>{k++;const v=585+(k%5);set(100,v);set(200,v);coils[122]=k%2;},300).unref();}
// addresses this unit doesn't have: any read that touches 2500..2509 is refused (Modbus error 2)
const gap=(a,n)=>a<2510&&a+n>2500;
net.createServer(sock=>{
 let buf=Buffer.alloc(0);
 sock.on("data",d=>{buf=Buffer.concat([buf,d]);
  while(buf.length>=12){const len=buf.readUInt16BE(4);if(buf.length<6+len)break;
   const tid=buf.readUInt16BE(0),uid=buf[6],fn=buf[7];
   const start=buf.readUInt16BE(8),cnt=buf.readUInt16BE(10);const buf0=buf;buf=buf.subarray(6+len);
   if((fn===3||fn===1)&&gap(start,cnt)&&fn===3){const h=Buffer.alloc(9);h.writeUInt16BE(tid,0);h.writeUInt16BE(0,2);h.writeUInt16BE(3,4);h[6]=uid;h[7]=0x83;h[8]=2;sock.write(h);continue;}
   if(fn===6||fn===16){const n=fn===6?1:cnt;const ok=writable(start,n);
    if(ok&&process.argv[5]!=="ignore"){if(fn===6)set(start,cnt);else for(let i=0;i<cnt;i++)set(start+i,buf0.readUInt16BE(13+i*2));}
    const h=Buffer.alloc(ok?12:9);h.writeUInt16BE(tid,0);h.writeUInt16BE(0,2);h.writeUInt16BE(ok?6:3,4);h[6]=uid;
    if(ok){h[7]=fn;h.writeUInt16BE(start,8);h.writeUInt16BE(fn===6?cnt:cnt,10);}else{h[7]=0x80|fn;h[8]=2;}
    sock.write(h);continue;}
   if(fn===4){const h=Buffer.alloc(9);h.writeUInt16BE(tid,0);h.writeUInt16BE(0,2);h.writeUInt16BE(3,4);h[6]=uid;h[7]=0x84;h[8]=1;sock.write(h);continue;}  // no input registers on this unit
   if(fn===1||fn===2){const src=fn===1?coils:dins;const nb=Math.ceil(cnt/8),body=Buffer.alloc(1+nb);body[0]=nb;for(let i=0;i<cnt;i++)if(src[start+i])body[1+(i>>3)]|=1<<(i&7);
    const h=Buffer.alloc(8);h.writeUInt16BE(tid,0);h.writeUInt16BE(0,2);h.writeUInt16BE(2+body.length,4);h[6]=uid;h[7]=fn;sock.write(Buffer.concat([h,body]));continue;}
   if(fn===3){const body=Buffer.alloc(1+cnt*2);body[0]=cnt*2;for(let i=0;i<cnt;i++)body.writeUInt16BE(regs[start+i]||0,1+i*2);
    const h=Buffer.alloc(8);h.writeUInt16BE(tid,0);h.writeUInt16BE(0,2);h.writeUInt16BE(2+body.length,4);h[6]=uid;h[7]=3;
    sock.write(Buffer.concat([h,body]));}
  }});
}).listen(port,"127.0.0.1",()=>console.log("fake ahu on",port));
