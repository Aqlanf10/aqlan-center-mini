using System;
using System.IO;
using System.Linq;
using System.Drawing;
using System.Collections.Generic;
using System.Security.Cryptography;

// Only the separate, screened training batch is supported. No patient editor access.
static partial class Review {
 static readonly string[] channels="A ANS B Me N Or Pog PNS R S Ar Co Gn Go Po LPM LIT LMT UPM UIA UIT UMT LIA Li Ls N' Pog' Sn Pn".Split(' ');
 // Origins for offsets learned from the operator. Never substitute an origin for a Mini label.
 static readonly string[] origins={"Ar","Pog Me B","UIT LIT","UMT LMT","Sn","Ar","Gn","Go","UMT","LMT","Pog'"};
 sealed class Map {
  public int width,height;
  public PointF[] a=new PointF[29];
  public PointF At(string key){int i=Array.IndexOf(channels,key);Need(i>=0);return a[i];}
  public PointF Axis {get{var s=At("S");var n=At("N");return new PointF(n.X-s.X,n.Y-s.Y);}}
  public double Scale {get{return Norm(Axis);}}
  public bool Valid {get{
   double side=Math.Max(width,height);
   return Axis.X>Scale*.75 && Scale>.10*side && Scale<.65*side &&
    At("Me").Y>At("N").Y && At("Pn").X>At("S").X && At("UIT").X>At("UMT").X;
  }}
  public PointF Origin(int key){
   var p=origins[key].Split(' ').Select(At).ToArray();
   return new PointF(p.Average(v=>v.X),p.Average(v=>v.Y));
  }
  public PointF Encode(int k,PointF point){
   PointF o=Origin(k),v=Axis;
   double x=point.X-o.X,y=point.Y-o.Y,d=Scale*Scale;
   return new PointF((float)((x*v.X+y*v.Y)/d),(float)((y*v.X-x*v.Y)/d));
  }
  public PointF Decode(int k,PointF delta){
   PointF o=Origin(k),v=Axis;
   return new PointF(o.X+delta.X*v.X-delta.Y*v.Y,o.Y+delta.Y*v.X+delta.X*v.Y);
  }
  public bool Inside(PointF p){return p.X>=0&&p.X<=width-1&&p.Y>=0&&p.Y<=height-1;}
 }
 static double Norm(PointF x){return Math.Sqrt((double)x.X*x.X+(double)x.Y*x.Y);}
 static double Dist(PointF a,PointF b){return Norm(new PointF(a.X-b.X,a.Y-b.Y));}
 static float Median(IEnumerable<float> samples){
  var p=samples.OrderBy(x=>x).ToArray();Need(p.Length>0);
  return (p[(p.Length-1)/2]+p[p.Length/2])*.5f;
 }
 static PointF Fit(IEnumerable<PointF> examples){
  var a=examples.ToArray();
  return new PointF(Median(a.Select(p=>p.X)),Median(a.Select(p=>p.Y)));
 }
 static int Dim(byte[] png,int start){return System.Net.IPAddress.NetworkToHostOrder(BitConverter.ToInt32(png,start));}
 static Map[] ReadMaps(Batch batch){
  byte[] encrypted=File.ReadAllBytes(Path.Combine(home,"training-anchors.dpapi"));
  byte[] buf=ProtectedData.Unprotect(encrypted,batch.seal,DataProtectionScope.CurrentUser);
  try{
   Need(buf.Length==48*272&&BitConverter.ToString(Hash(buf)).Replace("-","")==Pins.Anchors);
   var maps=new Map[48];
   using(var r=new BinaryReader(new MemoryStream(buf))){
    for(int i=0;i<48;i++){
     var source=r.ReadBytes(32);
     int idx=batch.hashes.FindIndex(h=>Eq(source,h));
     Need(idx>=0&&maps[idx]==null);
     var m=new Map{width=r.ReadInt32(),height=r.ReadInt32()};
     Need(Dim(batch.images[idx],16)==m.width&&Dim(batch.images[idx],20)==m.height);
     for(int j=0;j<29;j++){m.a[j]=new PointF(r.ReadSingle(),r.ReadSingle());Need(m.Inside(m.a[j]));}
     maps[idx]=m;
    }
   }
   return maps;
  }finally{Array.Clear(buf,0,buf.Length);}
 }
 // Fixed training reference. Later accepts, edits and machine proposals never feed back.
 sealed class Assistant {
  public Assistant(){}
  public Map[] maps;
  public PointF?[] offsets=new PointF?[11];
  public bool[] seen=new bool[48];
  public PointF? Suggest(int index,int key,Frame f){
   var m=maps[index];
   if(seen[index]||f.face!=2||f.pts[key].HasValue||f.unclear[key]||!m.Valid||
      m.width!=f.w||m.height!=f.h||!offsets[key].HasValue)return null;
   var p=m.Decode(key,offsets[key].Value);
   return m.Inside(p)?(PointF?)p:null;
  }
  public Assistant(Batch b,Session fixedLabels,bool audit){
   maps=ReadMaps(b);
   var frames=fixedLabels.frames;
   var data=Enumerable.Range(0,48).Where(i=>frames[i].Count()>0).ToArray();
   foreach(int i in data){
    var f=frames[i];seen[i]=true;
    Need(f.w==maps[i].width&&f.h==maps[i].height);
   }
   int usable=0,possible=0;
   for(int k=0;k<11;k++){
    int[] ids=data.Where(i=>frames[i].face==2&&maps[i].Valid&&frames[i].pts[k].HasValue&&!frames[i].unclear[k]).ToArray();
    if(ids.Length<2)continue;
    Func<int,PointF> truth=i=>frames[i].pts[k].Value;
    Func<int,PointF> delta=i=>maps[i].Encode(k,truth(i));
    Func<int,PointF> normal=i=>new PointF((truth(i).X+.5f)/frames[i].w,(truth(i).Y+.5f)/frames[i].h);
    double error=0,baseline=0,relative=0;
    foreach(int i in ids){
     var others=ids.Where(j=>j!=i).ToArray();
     var m=maps[i];
     Need(Dist(m.Decode(k,delta(i)),truth(i))<.002);
     var loc=m.Decode(k,Fit(others.Select(delta)));
     var generic=Fit(others.Select(normal));
     double dist=m.Inside(loc)?Dist(loc,truth(i)):Norm(new PointF(m.width,m.height));
     baseline+=Dist(new PointF(generic.X*m.width-.5f,generic.Y*m.height-.5f),truth(i));
     error+=dist;relative+=dist/m.Scale;
    }
    // Exploratory abstention rules, not a calibrated clinical confidence interval.
    var center=Fit(ids.Select(delta));
    bool show=ids.Length>=8&&error<baseline&&relative/ids.Length<=.10;
    int n=0;
    if(show){
     offsets[k]=center;
     for(int i=0;i<48;i++){
      if(Suggest(i,k,new Frame{w=maps[i].width,h=maps[i].height,face=2}).HasValue)n++;
     }
    }
    if(k<5){usable+=n;possible+=48-data.Length;}
    if(audit)Console.WriteLine("{0} n={1} naive={2:F2} loo={3:F2} fractionSN={4:F4} eligible={5}",keys[k],ids.Length,baseline/ids.Length,error/ids.Length,relative/ids.Length,n);
   }
   if(audit)Console.WriteLine("manual images={0} eligible slots={1}/{2}",data.Length,usable,possible);
  }
 }
 static Assistant FromSnapshot(Batch b,bool audit){
  string path=Path.Combine(home,"frozen-training","v00000001.dpapi");
  Need(BitConverter.ToString(Hash(File.ReadAllBytes(path))).Replace("-","")==Pins.Snapshot);
  var fixedLabels=new Session(b,Path.GetDirectoryName(path));
  Need(Directory.GetFiles(Path.GetDirectoryName(path),"v????????.dpapi").Length==1);
  fixedLabels.Restore();
  return new Assistant(b,fixedLabels,audit);
 }
 static void PersonalTest(){
  var m=new Map{width=800,height=640};
  m.a[9]=new PointF(100,100);m.a[4]=new PointF(300,120);m.a[3]=new PointF(310,450);
  m.a[28]=new PointF(450,240);m.a[20]=new PointF(400,300);m.a[21]=new PointF(255,250);
  var t=new PointF(115,164);
  var d=m.Encode(0,t);Need(Dist(t,m.Decode(0,d))<.001);
  Need(Dist(Fit(new[]{d,d,new PointF(1000,1000)}),d)<.001);
  var helper=new Assistant{maps=new[]{m}};
  helper.offsets[0]=d;
  var f=new Frame{w=800,h=640,face=2};
  Need(Dist(helper.Suggest(0,0,f).Value,t)<.001 && f.Count()==0);
  f.face=1;Need(!helper.Suggest(0,0,f).HasValue);
  f.face=2;f.unclear[0]=true;Need(!helper.Suggest(0,0,f).HasValue);
  f.unclear[0]=false;f.pts[0]=t;Need(!helper.Suggest(0,0,f).HasValue);
  f.pts[0]=null;helper.seen[0]=true;Need(!helper.Suggest(0,0,f).HasValue);
  helper.seen[0]=false;f.w=801;Need(!helper.Suggest(0,0,f).HasValue);
  f.w=800;m.a[4]=m.a[9];Need(!helper.Suggest(0,0,f).HasValue);
 }
}
