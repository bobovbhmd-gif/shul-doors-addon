// Pretend BACnet/IP device (made up name and model) answering Who-Is and ReadProperty, for tests.
const dgram=require("dgram");const port=+process.argv[2]||47808, host=process.argv[3]||"127.0.0.2";
const s=dgram.createSocket("udp4");const INST=2001;
const props={77:"Test AHU",121:"Test Vendor",70:"TX-100",44:"11.32",58:"Test room"};
function str(v){const t=Buffer.from(v,"utf8");return Buffer.concat([Buffer.from([0x75,t.length+1,0]),t]);}
function wrap(apdu){const n=Buffer.concat([Buffer.from([1,0]),apdu]);const b=Buffer.alloc(4+n.length);b[0]=0x81;b[1]=0x0a;b.writeUInt16BE(b.length,2);n.copy(b,4);return b;}
const oid=Buffer.alloc(4);oid.writeUInt32BE(((8<<22)|INST)>>>0);
s.on("message",(b,r)=>{const a=b.subarray(6);
 if(a[0]===0x10&&a[1]===0x08){s.send(wrap(Buffer.concat([Buffer.from([0x10,0x00,0xc4]),oid,Buffer.from([0x22,0x05,0xc4,0x91,0x00,0x21,0x07])])),r.port,r.address);return;}
 if((a[0]>>4)===0&&a[3]===0x0c){const inv=a[2];const inst=a.readUInt32BE(5)&0x3fffff;const prop=a[10];
  if(inst!==INST&&inst!==4194303){s.send(wrap(Buffer.from([0x50,inv,0x0c,0x91,1,0x91,31])),r.port,r.address);return;}
  let val;if(prop===75)val=Buffer.concat([Buffer.from([0xc4]),oid]);else if(props[prop])val=str(props[prop]);else{s.send(wrap(Buffer.from([0x50,inv,0x0c,0x91,2,0x91,32])),r.port,r.address);return;}
  s.send(wrap(Buffer.concat([Buffer.from([0x30,inv,0x0c,0x0c]),oid,Buffer.from([0x19,prop,0x3e]),val,Buffer.from([0x3f])])),r.port,r.address);}
});
s.bind(port,host,()=>console.log("mock up",host,port));
