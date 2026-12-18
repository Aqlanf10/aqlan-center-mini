using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Drawing;
using System.Drawing.Imaging;
using System.Windows.Forms;
using System.Security.Cryptography;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Threading;

static partial class Review {
 internal const string KeyName="AarizTrainingVisual48-v1";
 static readonly string home=AppDomain.CurrentDomain.BaseDirectory;
 internal static void Need(bool ok){ if(!ok) throw new InvalidDataException(); }
 internal static byte[] Hash(byte[] a){using(var sha=SHA256.Create()) return sha.ComputeHash(a);}
 internal static bool Eq(byte[] a,byte[] b){
  if(a.Length!=b.Length)return false;
  int n=0; for(int i=0;i<a.Length;i++) n|=a[i]^b[i];return n==0;
 }
 static byte[] Unwrap(byte[] wrapped){
  using(var k=CngKey.Open(KeyName,CngProvider.MicrosoftSoftwareKeyStorageProvider,CngKeyOpenOptions.UserKey))
  using(var r=new RSACng(k)){
   Need(!k.IsMachineKey && k.ExportPolicy==CngExportPolicies.None && r.KeySize==3072);
   return r.Decrypt(wrapped,RSAEncryptionPadding.OaepSHA256);
  }
 }
 internal static byte[] Decode(byte[] b,Func<byte[],byte[]> unwrap){
  Need(b.Length>440 && Encoding.ASCII.GetString(b,0,4)=="ART2");
  byte[] secret=unwrap(b.Skip(4).Take(384).ToArray());
  try{
   Need(secret.Length==64);
   using(var mac=new HMACSHA256(secret.Skip(32).ToArray()))
    Need(Eq(mac.ComputeHash(b,0,b.Length-32),b.Skip(b.Length-32).ToArray()));
   using(var aes=Aes.Create()){
    aes.Mode=CipherMode.CBC;aes.Padding=PaddingMode.PKCS7;
    aes.Key=secret.Take(32).ToArray();aes.IV=b.Skip(388).Take(16).ToArray();
    using(var d=aes.CreateDecryptor())return d.TransformFinalBlock(b,404,b.Length-436);
   }
  }finally{Array.Clear(secret,0,secret.Length);}
 }
 internal class Batch:IDisposable{
  internal List<byte[]> images=new List<byte[]>();
  internal List<byte[]> hashes=new List<byte[]>();
  internal byte[] seal;
  internal static Batch Parse(byte[] plain){
   var p=new Batch();
   using(var r=new BinaryReader(new MemoryStream(plain))){
    p.seal=r.ReadBytes(32);
    for(int i=0;i<48;i++){
     byte[] source=r.ReadBytes(32), hash=r.ReadBytes(32);
     int n=r.ReadInt32(); Need(n>32 && n<=67108864 && source.Length==32);
     var data=r.ReadBytes(n);
     Need(data.Length==n && Eq(Hash(data),hash) && !p.hashes.Any(x=>Eq(x,source)));
     Need(data[0]==137 && Encoding.ASCII.GetString(data,1,3)=="PNG");
     p.hashes.Add(source);p.images.Add(data);
    }
    Need(r.BaseStream.Position==plain.Length);
   }return p;
  }
  internal Bitmap Open(int i){
   using(var s=new MemoryStream(images[i]))using(var im=Image.FromStream(s,false,true)){
    Need(im.Width>0 && im.Height>0 && (long)im.Width*im.Height<=32000000);
    return new Bitmap(im);
   }
  }
  public void Dispose(){foreach(var a in images)Array.Clear(a,0,a.Length);}
 }
 internal static Batch Load(){
  string p=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AarizTrainingReview48","training48.aariz");
  Need(new FileInfo(p).Length<=512*1024*1024);
  byte[] b=File.ReadAllBytes(p);
  Need(String.Equals(BitConverter.ToString(Hash(b)).Replace("-",""), File.ReadAllText(p+".sha256").Trim(),StringComparison.OrdinalIgnoreCase));
  Need(BitConverter.ToString(Hash(b)).Replace("-","")==Pins.Batch);
  byte[] plain=Decode(b,Unwrap);
  try{return Batch.Parse(plain);}finally{Array.Clear(plain,0,plain.Length);}
 }

 [DllImport("user32.dll")]static extern bool SetWindowDisplayAffinity(IntPtr hWnd,uint affinity);
 [DllImport("user32.dll")]static extern bool SetProcessDPIAware();
 [DllImport("kernel32.dll")]static extern uint WTSGetActiveConsoleSessionId();
 static bool Local(){return !SystemInformation.TerminalServerSession&&WTSGetActiveConsoleSessionId()==(uint)Process.GetCurrentProcess().SessionId;}
 static string[] keys={"Ba","D","OcclA","OcclP","Col","Ar","Gn","Go","U6","L6","PogS"};
 static string[] names={"البازيون","مركز الارتفاق الذقني","الإطباقية الأمامية","الإطباقية الخلفية","عميد الأنف","المفصلي","الغناثيون","زاوية الفك","الرحى العلوية الأولى","الرحى السفلية الأولى","الذقن الرخوة"};
 static string[] hints={"أدنى نقطة أمامية في الثقبة العظمى حسب الإرشاد العربي في Mini.","عيّن المركز الهندسي للارتفاق العظمي للذقن.","عيّن منتصف التغطية القاطعية لتحديد مستوى الإطباق.","عيّن تماس الأرحاء الأولى لمستوى الإطباق الوظيفي.","عيّن الحافة السفلية لعميد الأنف للزاوية الأنفية الشفوية.","تقاطع قاعدة الجمجمة مع الحافة الخلفية للعنق اللقمي.","النقطة الأمامية السفلية للذقن العظمي بين Pog وMe.","عيّن نقطة منصف زاوية الفرع الصاعد وجسم الفك على محيط الفك.","عيّن موضع التماس الإطباقي للحدبة الأنسية للرحى العلوية الأولى.","عيّن موضع التماس الإطباقي للحدبة الأنسية للرحى السفلية الأولى.","عيّن أكثر نقطة أمامية بروزًا على محيط الأنسجة الرخوة للذقن."};
 static string[] uses={"ريكيتس · محور الوجه FACIAL_AXIS","شتاينر · SND","Wits، SN_OCCL، OVERJET، OVERBITE، ميل مستوى الإطباق وL1_OP_DOWNS","Wits، SN_OCCL، OVERJET، OVERBITE، ميل مستوى الإطباق وL1_OP_DOWNS","ريكيتس · NASOLABIAL","جاراباك · السرج والمفصل وزاوية الفك ومجموع الزوايا","SN_GOGN وY_AXIS_FH وYAXIS وCO_GN وMM_DIFF ومحور الوجه","FMA وIMPA وFMIA وSN_GOGN وزوايا ونسبة جاراباك وODI وAB_MAND وKIM_CF","بديل خلفي لميل الإطباق وL1_OP_DOWNS عند غياب OcclP","بديل خلفي لميل الإطباق وL1_OP_DOWNS عند غياب OcclP","ريكيتس · مسافتا الشفتين LS_ELINE وLI_ELINE"};
 static byte[] schema=Hash(Encoding.UTF8.GetBytes("Mini-Teach-v1|b1711c8|native-xy-pixel-center|"+String.Join("|",keys)+"|"+String.Join("|",hints)));
 sealed class Pad:Panel{internal Pad(){DoubleBuffered=true;ResizeRedraw=true;}internal void TestClick(Point p){OnMouseDown(new MouseEventArgs(MouseButtons.Left,1,p.X,p.Y,0));}}
 sealed class Frame{
  public byte face; public PointF?[] pts=new PointF?[11];public bool[] unclear=new bool[11];
  public int w,h;
  public int Count(){return pts.Count(x=>x.HasValue)+unclear.Count(x=>x);}
  public bool Inside(PointF p){return p.X>=0&&p.Y>=0&&p.X<=w-1&&p.Y<=h-1;}
 }
 sealed class Session{
  public int index,tool; public Frame[] frames=Enumerable.Range(0,48).Select(x=>new Frame()).ToArray();
  Batch b;string dir;
  public Session(Batch data,string folder){b=data;dir=folder;}
  byte[] Pack(){
   using(var s=new MemoryStream())using(var w=new BinaryWriter(s)){
    w.Write(schema);w.Write(b.seal);w.Write(index);w.Write(tool);
    for(int i=0;i<48;i++){
     Frame f=frames[i];w.Write(b.hashes[i]);w.Write(f.w);w.Write(f.h);w.Write(f.face);
     for(int j=0;j<11;j++){
      Need(!f.pts[j].HasValue||(!f.unclear[j]&&f.face!=0&&f.Inside(f.pts[j].Value)));
      w.Write(keys[j]);w.Write((byte)(f.unclear[j]?2:(f.pts[j].HasValue?1:0)));
      if(f.pts[j].HasValue){var p=f.pts[j].Value;w.Write(p.X);w.Write(p.Y);}
     }
    }
    return s.ToArray();
   }
  }
  public void Restore(){
   if(!Directory.Exists(dir))return;
   string path=Directory.GetFiles(dir,"v????????.dpapi").OrderByDescending(x=>x,StringComparer.Ordinal).FirstOrDefault();
   if(path==null)return;
   var raw=ProtectedData.Unprotect(File.ReadAllBytes(path),b.seal,DataProtectionScope.CurrentUser);
   using(var r=new BinaryReader(new MemoryStream(raw))){
    Need(Eq(schema,r.ReadBytes(32))&&Eq(b.seal,r.ReadBytes(32)));
    index=r.ReadInt32();tool=r.ReadInt32();Need(index>=0&&index<48&&tool>=0&&tool<11);
    for(int i=0;i<48;i++){
     Need(Eq(r.ReadBytes(32),b.hashes[i]));
     var f=frames[i];f.w=r.ReadInt32();f.h=r.ReadInt32();f.face=r.ReadByte();
     Need(f.face<=2);
     for(int j=0;j<11;j++){
      Need(r.ReadString()==keys[j]);byte mode=r.ReadByte();Need(mode<=2);
      f.unclear[j]=mode==2;
      f.pts[j]=mode==1?(PointF?)new PointF(r.ReadSingle(),r.ReadSingle()):null;
     }
    }
    Need(r.BaseStream.Position==raw.Length&&Eq(raw,Pack()));
   }
  }
  public void Save(){
   Directory.CreateDirectory(dir);
   byte[] raw=Pack(),enc=ProtectedData.Protect(raw,b.seal,DataProtectionScope.CurrentUser);
   int n=Directory.GetFiles(dir,"v????????.dpapi").Length+1;
   string path=Path.Combine(dir,"v"+n.ToString("D8")+".dpapi"),temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
   using(var fs=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)){fs.Write(enc,0,enc.Length);fs.Flush(true);}
   Need(Eq(raw,ProtectedData.Unprotect(File.ReadAllBytes(temp),b.seal,DataProtectionScope.CurrentUser)));
   File.Move(temp,path);
  }
 }
 sealed class Teach:Form{
  CheckBox optional=new CheckBox();
  int Limit {get{return optional.Checked?11:5;}}
  int Complete {get{return Enumerable.Range(0,Limit).Count(k=>current.pts[k].HasValue||current.unclear[k]);}}
  void FirstRemaining(){state.tool=0;for(int i=0;i<Limit;i++)if(!current.unclear[i]&&!current.pts[i].HasValue){state.tool=i;break;}}
  Assistant assistant;
  PointF? Hint {get{return demo||paused||assistant==null||pending.HasValue?null:assistant.Suggest(state.index,state.tool,current);}}
  Session state;Batch data;Bitmap pic;bool demo,paused,busy;PointF? pending;Point drag;
  Pad pad=new Pad();ListBox list=new ListBox();Label help=new Label(),title=new Label();
  Button accept=new Button(),skip=new Button(),clear=new Button(),left=new Button(),right=new Button(),prev=new Button(),next=new Button(),reset=new Button(),resume=new Button(),save=new Button();
  Frame current{get{return state.frames[state.index];}}
  float zoom=1,dx=0,dy=0;
  float ScaleNow{get{return zoom*Math.Min(pad.ClientSize.Width/(float)current.w,pad.ClientSize.Height/(float)current.h);}}
  PointF ToScreen(PointF a){return new PointF(pad.Width*.5f+dx+(a.X-(current.w-1)*.5f)*ScaleNow,pad.Height*.5f+dy+(a.Y-(current.h-1)*.5f)*ScaleNow);}
  PointF Pixel(PointF p){return new PointF((p.X-pad.Width*.5f-dx)/ScaleNow+(current.w-1)*.5f,(p.Y-pad.Height*.5f-dy)/ScaleNow+(current.h-1)*.5f);}
  void Zoom(PointF at,float factor){
   PointF p=Pixel(at);zoom=Math.Max(1,Math.Min(15,zoom*factor));var u=ToScreen(p);dx+=at.X-u.X;dy+=at.Y-u.Y;
   if(zoom<=1)dx=dy=0;pad.Invalidate();
  }
  void LoadCurrent(){
   if(!demo)Need(Local());
   if(pic!=null)pic.Dispose();pic=data.Open(state.index);
   if(current.w!=0)Need(current.w==pic.Width&&current.h==pic.Height);
   current.w=pic.Width;current.h=pic.Height;
   zoom=1;dx=dy=0;pending=null;if(state.tool>=Limit)FirstRemaining();
   RefreshPage();
  }
  void Draw(object o,PaintEventArgs e){
   if(paused||pic==null)return;
   Graphics g=e.Graphics;float k=ScaleNow;
   var corner=ToScreen(new PointF(-.5f,-.5f));
   g.DrawImage(pic,new RectangleF(corner.X,corner.Y,current.w*k,current.h*k));
   for(int i=0;i<Limit;i++){
    if(!current.pts[i].HasValue)continue;var p=ToScreen(current.pts[i].Value);
    g.FillEllipse(Brushes.Black,p.X-5,p.Y-5,10,10);g.FillEllipse(Brushes.Aqua,p.X-3,p.Y-3,6,6);
    g.DrawString(keys[i],Font,Brushes.Aqua,p.X+5,p.Y-12);
   }
   var proposal=Hint;
   if(proposal.HasValue){
    var v=ToScreen(proposal.Value);
    g.DrawEllipse(Pens.Black,v.X-8,v.Y-8,16,16);g.DrawEllipse(Pens.Orange,v.X-7,v.Y-7,14,14);
    g.DrawString(keys[state.tool]+" ?",Font,Brushes.Orange,v.X+8,v.Y-12);
   }
   if(pending.HasValue){var p=ToScreen(pending.Value);g.FillEllipse(Brushes.Black,p.X-6,p.Y-6,12,12);g.FillEllipse(Brushes.Gold,p.X-4,p.Y-4,8,8);g.DrawEllipse(Pens.Gold,p.X-12,p.Y-12,24,24);}
  }
  void RefreshPage(){
   busy=true;var f=current;
   title.Text=paused?"الشاشة محجوبة • استأنف على شاشة خاصة فقط":"صورة تدريب "+(state.index+1)+" من 48     •     مكتمل "+Complete+" من "+Limit+"     •     "+(f.face==0?"حدّد اتجاه الوجه أولًا":f.face==1?"الوجه نحو اليسار":"الوجه نحو اليمين")+"     •     "+(pending.HasValue?(f.face==0?"النقطة مؤقتة • اختر اتجاه الأنف ثم ثبّت":"الأصفر مؤقت، اضغط تثبيت"):Complete==Limit?"اكتملت المجموعة • انتقل للصورة التالية":"انقر موضع النقطة ثم ثبّت");
   list.BeginUpdate();list.Items.Clear();
   for(int i=0;i<Limit;i++)list.Items.Add((f.pts[i].HasValue?"✓  ":f.unclear[i]?"؟  ":"    ")+keys[i]+"   "+names[i]);
   list.SelectedIndex=state.tool;list.EndUpdate();busy=false;
   help.Text=keys[state.tool]+"  •  "+hints[state.tool]+"\n"+uses[state.tool];
   if(Hint.HasValue)title.Text="صورة "+(state.index+1)+" من 48    •    الدائرة البرتقالية اقتراح غير مؤكد. انقر للتصحيح أو ثبّت بعد المراجعة.";
   accept.Enabled=!paused&&(pending.HasValue||Hint.HasValue)&&f.face!=0;skip.Enabled=!paused&&f.face!=0;
   clear.Enabled=!paused&&(pending.HasValue||f.pts[state.tool].HasValue||f.unclear[state.tool]);
   prev.Enabled=!paused&&state.index>0&&!pending.HasValue;next.Enabled=!paused&&state.index<47&&!pending.HasValue;
   left.Enabled=right.Enabled=!paused;
   optional.Enabled=list.Enabled=!paused&&!pending.HasValue;reset.Enabled=!paused;
   accept.Text=f.face==0?"اختر اتجاه الأنف":Hint.HasValue?"تثبيت الاقتراح":"تثبيت النقطة";
   clear.Text=pending.HasValue?"إلغاء النقطة المؤقتة":"مسح النقطة";
   title.BackColor=f.face==0?Color.FromArgb(131,68,11):BackColor;
   save.Enabled=!paused&&!pending.HasValue;
   left.BackColor=f.face==1?Color.Teal:Color.DarkSlateGray;right.BackColor=f.face==2?Color.Teal:Color.DarkSlateGray;
   resume.Visible=paused;pad.Visible=!paused;pad.Invalidate();
  }
  void SetFace(byte face){if(paused)return;current.face=face;state.Save();RefreshPage();}
  void MovePage(int amount){
   if(paused||pending.HasValue||state.index+amount<0||state.index+amount>=48)return;
   state.index+=amount;FirstRemaining();
   LoadCurrent();state.Save();
  }
  void Pick(PointF at){
   if(paused)return;
   var p=Pixel(at);
   if(!current.Inside(p)){title.Text="انقر داخل حدود الأشعة، أو اضغط ملاءمة";return;}
   pending=p;RefreshPage();
  }
  void Commit(bool invisible){
   if(!invisible&&!pending.HasValue)pending=Hint;
   if(paused||current.face==0||(!invisible&&!pending.HasValue))return;
   int i=state.tool;current.pts[i]=invisible?null:pending;current.unclear[i]=invisible;pending=null;
   for(int j=1;j<=Limit;j++){int t=(i+j)%Limit;if(!current.unclear[t]&&!current.pts[t].HasValue){state.tool=t;break;}}
   state.Save();RefreshPage();
  }
  void Remove(){
   if(paused)return;
   if(pending.HasValue)pending=null;
   else{current.pts[state.tool]=null;current.unclear[state.tool]=false;state.Save();}
   RefreshPage();
  }
  void Shield(){if(pic==null||paused)return;paused=true;RefreshPage();}
  void Unshield(){if(!demo)Need(Local()&&SetWindowDisplayAffinity(Handle,17));paused=false;RefreshPage();}
  public Teach(Batch b,Session s,bool synthetic){
   state=s;data=b;demo=synthetic;
   if(!demo)assistant=FromSnapshot(b,false);
   Text="Mini Ceph Teach 48 | مساعد النقاط الخمس • إصدار 3";Font=new Font("Tahoma",10);
   ClientSize=new Size(1100,760);MinimumSize=new Size(850,590);WindowState=FormWindowState.Maximized;
   BackColor=Color.FromArgb(15,27,40);ForeColor=Color.White;
   title.Height=48;title.TextAlign=ContentAlignment.MiddleCenter;title.Dock=DockStyle.Top;title.RightToLeft=RightToLeft.Yes;
   var side=new TableLayoutPanel{Width=350,Dock=DockStyle.Right,ColumnCount=2,RowCount=9,Padding=new Padding(5)};
   side.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));side.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));
   for(int i=0;i<9;i++)side.RowStyles.Add(i==1?new RowStyle(SizeType.Percent,100):new RowStyle(SizeType.Absolute,i==2?102:43));
   Action<Button,string,int,int> add=(b0,txt,col,row)=>{
    b0.Text=txt;b0.Dock=DockStyle.Fill;b0.BackColor=Color.DarkSlateGray;b0.FlatStyle=FlatStyle.Flat;side.Controls.Add(b0,col,row);
   };
   add(left,"الوجه لليسار",0,0);add(right,"الوجه لليمين",1,0);
   list.Dock=DockStyle.Fill;list.IntegralHeight=false;list.BackColor=BackColor;list.ForeColor=ForeColor;list.Font=new Font("Tahoma",11);
   side.Controls.Add(list,0,1);side.SetColumnSpan(list,2);
   help.Dock=DockStyle.Fill;help.TextAlign=ContentAlignment.MiddleCenter;help.RightToLeft=RightToLeft.Yes;
   side.Controls.Add(help,0,2);side.SetColumnSpan(help,2);
   add(accept,"تثبيت النقطة",1,3);accept.BackColor=Color.Teal;add(skip,"غير واضحة",0,3);
   add(clear,"إلغاء أو مسح",1,4);add(reset,"ملاءمة",0,4);
   add(prev,"الصورة السابقة",0,5);add(next,"الصورة التالية",1,5);
   add(save,"حفظ ومتابعة لاحقًا",0,6);side.SetColumnSpan(save,2);
   var guide=new Label{Text="العجلة للتكبير والسحب بالزر الأيمن للتحريك\nلتصحيح نقطة اخترها وانقر موضعها ثم ثبّت",TextAlign=ContentAlignment.MiddleCenter,Dock=DockStyle.Fill,RightToLeft=RightToLeft.Yes};
   side.Controls.Add(guide,0,7);side.SetColumnSpan(guide,2);side.SetRowSpan(guide,1);optional.Text="إظهار النظائر الستة اختياريًا للمراجعة";optional.Dock=DockStyle.Fill;optional.RightToLeft=RightToLeft.Yes;side.Controls.Add(optional,0,8);side.SetColumnSpan(optional,2);optional.CheckedChanged+=(o,e)=>{if(!busy&&pic!=null){FirstRemaining();RefreshPage();}};
   pad.Dock=DockStyle.Fill;pad.BackColor=Color.Black;pad.Cursor=Cursors.Cross;
   resume.Text="استئناف على شاشة خاصة";resume.Visible=false;resume.Dock=DockStyle.Fill;resume.BackColor=Color.Teal;
   Controls.Add(resume);Controls.Add(pad);Controls.Add(side);Controls.Add(title);
   pad.Paint+=Draw;
   pad.MouseEnter+=(o,e)=>pad.Focus();
   pad.MouseDown+=(o,e)=>{drag=e.Location;pad.Focus();if(e.Button==MouseButtons.Left)Pick(drag);};
   pad.MouseWheel+=(o,e)=>Zoom(e.Location,e.Delta>0?1.25f:.8f);
   pad.MouseMove+=(o,e)=>{if(e.Button==MouseButtons.Right&&zoom>1){dx+=e.X-drag.X;dy+=e.Y-drag.Y;drag=e.Location;pad.Invalidate();}};
   list.SelectedIndexChanged+=(o,e)=>{if(!busy&&!paused&&!pending.HasValue&&list.SelectedIndex>=0){state.tool=list.SelectedIndex;RefreshPage();}};
   accept.Click+=(o,e)=>Commit(false);skip.Click+=(o,e)=>Commit(true);clear.Click+=(o,e)=>Remove();
   prev.Click+=(o,e)=>MovePage(-1);next.Click+=(o,e)=>MovePage(1);
   left.Click+=(o,e)=>SetFace(1);right.Click+=(o,e)=>SetFace(2);save.Click+=(o,e)=>{state.Save();Close();};
   reset.Click+=(o,e)=>{dx=dy=0;zoom=1;pad.Invalidate();};
   resume.Click+=(o,e)=>Unshield();
   Shown+=(o,e)=>{if(!demo)Need(Local()&&SetWindowDisplayAffinity(Handle,17));LoadCurrent();};
   Deactivate+=(o,e)=>{if(!demo)Shield();};
   FormClosing+=(o,e)=>{if(!demo&&pending.HasValue&&MessageBox.Show(this,"تجاهل النقطة الصفراء غير المثبتة والخروج؟","خروج",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)e.Cancel=true;};
   FormClosed+=(o,e)=>{if(pic!=null)pic.Dispose();};
  }
  public void Test(){
   Need(demo);Opacity=0;ShowInTaskbar=false;Show();Application.DoEvents();
   Need(list.Items.Count==5&&pad.Width>200&&!accept.Enabled&&pic.Width==917);
   var pt=new PointF(433.4f,122.75f);pad.TestClick(Point.Round(ToScreen(pt)));Need(pending.HasValue&&!accept.Enabled&&right.Enabled&&left.Enabled);
   Commit(false);Need(!current.pts[0].HasValue);
   right.PerformClick();Need(current.face==2&&pending.HasValue&&accept.Enabled);
   Zoom(new PointF(310,230),2.5f);
   Pick(ToScreen(pt));Need(pending.HasValue&&!current.pts[0].HasValue&&!next.Enabled);
   Need(Math.Abs(pending.Value.X-pt.X)<.001&&Math.Abs(pending.Value.Y-pt.Y)<.001);
   var empty=new Session(data,Path.Combine(home,"test-only"));empty.Restore();Need(!empty.frames[0].pts[0].HasValue);
   Shield();Need(!pad.Visible&&resume.Visible);resume.PerformClick();
   accept.PerformClick();Need(current.pts[0].HasValue&&state.tool==1);
   skip.PerformClick();Need(!current.pts[1].HasValue&&current.unclear[1]&&state.tool==2);
   list.SelectedIndex=0;Pick(ToScreen(new PointF(108,89)));clear.PerformClick();Need(current.pts[0].Value.X>430);
   Pick(ToScreen(new PointF(202,95)));accept.PerformClick();
   for(int i=2;i<5;i++){list.SelectedIndex=i;skip.PerformClick();}
   Need(Complete==5&&list.Items.Count==5&&state.tool<5);
   optional.Checked=true;Need(list.Items.Count==11&&state.tool==5);
   skip.PerformClick();optional.Checked=false;Need(list.Items.Count==5&&current.unclear[5]&&Complete==5);
   next.PerformClick();Need(state.index==1&&current.face==0&&pic.Width==743);
   left.PerformClick();Need(current.face==1);save.PerformClick();
   var copy=new Session(data,Path.Combine(home,"test-only"));copy.Restore();
   Need(copy.index==1&&copy.frames[1].face==1&&copy.frames[0].face==2&&copy.frames[0].unclear[1]&&copy.frames[0].unclear[5]&&!copy.frames[0].pts[1].HasValue);
   Need(Math.Abs(copy.frames[0].pts[0].Value.X-202)<.001&&Math.Abs(copy.frames[0].pts[0].Value.Y-95)<.001);
   data.hashes[0][0]^=1;bool held=false;
   try{copy.Restore();}catch(InvalidDataException){held=true;}
   Need(held);
  }
 }
 [STAThread]public static int Main(string[] args){
  try{
   SetProcessDPIAware();Application.EnableVisualStyles();Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
   if(args.Length==1&&args[0]=="--test"){
    PersonalTest();Need(!Directory.Exists(Path.Combine(home,"test-only")));
    using(var b=new Batch()){
     b.seal=Hash(Encoding.UTF8.GetBytes("synthetic only"));
     for(int i=0;i<48;i++){
      b.hashes.Add(Hash(BitConverter.GetBytes(i)));
      if(i<2)using(var bmp=new Bitmap(i==0?917:743,i==0?619:1003))using(var ms=new MemoryStream()){
       bmp.Save(ms,ImageFormat.Png);b.images.Add(ms.ToArray());
      }
     }
     using(var f=new Teach(b,new Session(b,Path.Combine(home,"test-only")),true))f.Test();
    }
    return 0;
   }
   if(args.Length==1&&args[0]=="--audit"){
    using(var pack=Load()){FromSnapshot(pack,true);}
    return 0;
   }
   Need(args.Length==0&&Local());
   using(var m=new Mutex(false,"Local\\MiniCephTeach48V1")){
    if(!m.WaitOne(0)){MessageBox.Show("أداة التعليم مفتوحة بالفعل.");return 0;}
    if(MessageBox.Show("شاشة خاصة دون تسجيل أو مشاركة؟ تعليم بحثي على دفعة التدريب فقط.","Mini Ceph Teach 48",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return 0;
    using(var b=Load()){
     var state=new Session(b,Path.Combine(home,"manual-v1"));
     state.Restore();Application.Run(new Teach(b,state,false));
    }
   }
   return 0;
  }catch(Exception e){if(args.Length==0)MessageBox.Show("توقفت الأداة. راجع الحزمة والشاشة الخاصة وسجل الحفظ. لم تتغير الصور.");else Console.WriteLine(e.GetType().Name);return 1;}
 }
}
