"""Offline V3 CPU inference for the approved public training batch only."""
import hashlib
import struct
from pathlib import Path

import torch
import numpy as np
from torch import nn
import torch.nn.functional as F
from PIL import Image, ImageFilter
from safetensors.torch import load

SYMBOLS="A ANS B Me N Or Pog PNS R S Ar Co Gn Go Po LPM LIT LMT UPM UIA UIT UMT LIA Li Ls N' Pog' Sn Pn".split()

def block(a,b,stride):
    return nn.Sequential(nn.Conv2d(a,b,3,stride,padding=1,bias=False),nn.BatchNorm2d(b),nn.SiLU(),
                         nn.Conv2d(b,b,3,padding=1,bias=False),nn.BatchNorm2d(b),nn.SiLU())

class Fine(nn.Module):
 def __init__(self):
  super().__init__()
  self.a=block(1,8,2);self.b=block(8,16,2);self.c=block(16,28,2)
  self.d=block(28,48,2);self.e=block(48,64,2)
  self.h=block(112,48,1);self.i=block(76,28,1);self.j=block(44,20,1)
  self.k=nn.Sequential(block(28,16,1),nn.Conv2d(16,29,1))
 def forward(self,x):
  def up(a,b):return torch.cat([F.interpolate(a,scale_factor=2,mode='bilinear',align_corners=False),b],1)
  a=self.a(x);b=self.b(a);c=self.c(b);d=self.d(c)
  h=self.h(up(self.e(d),d))
  return self.k(up(self.j(up(self.i(up(h,c)),b)),a))
def raster(im,side=256):
 w,h=im.size
 scale=max(w,h)/float(side)
 # Low pass before sampling. Exact isotropic, pixel-centred fit and padding.
 filt=im.filter(ImageFilter.GaussianBlur(.42*scale))
 thumb=filt.transform((side,side),Image.Transform.AFFINE,(scale,0,(w-side*scale)/2,0,scale,(h-side*scale)/2),resample=Image.Resampling.BILINEAR,fillcolor=0)
 x=torch.from_numpy(np.array(thumb)).float()
 return ((x-x.mean())/x.std().clamp(min=5)).clamp(-3,3).unsqueeze(0)

@torch.no_grad()
def decode(net,x):
 # Align displaced heatmaps before pooling. Bounded subpixel location around each peak.
 shifts=[(0,0),(4,0),(-4,0),(0,4),(0,-4)]
 preds=[]
 for a,b in shifts:
  v=F.pad(x,(4,4,4,4),mode="replicate")[:,:,4-b:260-b,4-a:260-a]
  z=net(v.contiguous(memory_format=torch.channels_last))
  p=z.flatten(2).softmax(-1).view_as(z)
  p=F.pad(p,(2,2,2,2))[:,:,2+b//2:130+b//2,2+a//2:130+a//2]
  preds.append(p)
 p=torch.stack(preds).mean(0)
 top=p.flatten(2).argmax(-1)
 X=top%128;Y=top//128
 u=torch.arange(128)
 xx=(u-X[...,None]).abs()<=4;yy=(u-Y[...,None]).abs()<=4
 window=p*xx[:,:,None,:]*yy[:,:,:,None]
 mass=window.sum((-2,-1))
 xs=(window.sum(2)*u).sum(-1)/mass
 ys=(window.sum(3)*u).sum(-1)/mass
 return torch.stack([xs,ys],-1).numpy(),mass.numpy()

class Local(Fine):
 def __init__(self,count):
  super().__init__()
  self.k[-1]=nn.Conv2d(16,count,1)

def crop(x,c,scale,angle,sharpen):
 a=scale*torch.cos(angle)
 b=scale*torch.sin(angle)
 mat=torch.stack([a,-b,b,a],1).view(-1,2,2)
 grid=F.affine_grid(torch.cat([mat/64*40,((c+.5)/64-1).unsqueeze(-1)],2),(len(x),1,160,160),align_corners=False)
 p=F.grid_sample(x,grid,align_corners=False,padding_mode='border')
 p=(p-p.mean((2,3),keepdim=True))/p.std((2,3),keepdim=True).clamp(min=.1)
 if sharpen:
  p=p+.8*(p-F.avg_pool2d(p,9,1,4,count_include_pad=False))
 return p.clamp(-3,3),mat

@torch.no_grad()
def refine(net,x,base,dental=False):
 c=torch.tensor(base).mean(1)
 points=[]
 mid,lo,hi=(.66,.61,.71) if dental else (1.16,1.09,1.23)
 for a,s,t in [(mid,0,0),(lo,0,0),(hi,0,0),(mid,2,0),(mid,-2,0),(mid,0,2),(mid,0,-2)]:
  center=c+torch.tensor([[s,t]])
  p,_=crop(x,center,torch.full((len(x),),a),torch.zeros(len(x)),dental)
  z=net(p.contiguous(memory_format=torch.channels_last))
  prob=z.flatten(2).softmax(-1).view_as(z)
  top=prob.flatten(2).argmax(-1)
  u=torch.arange(80)
  mx=(u-(top%80)[...,None]).abs()<=4
  my=(u-(top//80)[...,None]).abs()<=4
  prob=prob*mx[:,:,None,:]*my[:,:,:,None]
  mass=prob.sum((2,3))
  ij=torch.stack([(prob.sum(2)*u).sum(-1)/mass,(prob.sum(3)*u).sum(-1)/mass],-1)
  points.append(center[:,None]+(ij-39.5)*a)
 return torch.stack(points).median(dim=0).values.numpy()
def apply(base,local,focus,alpha):
 out=base.copy()
 delta=local-base[:,focus]
 ok=np.isfinite(delta).all(-1)&(np.linalg.norm(delta,axis=-1)<=6)
 out[:,focus]+=np.where(ok[:,:,None],delta*np.array(alpha)[None,:,None],0)
 return out


def checkpoint(model,path,digest):
    raw=Path(path).read_bytes()
    if hashlib.sha256(raw).hexdigest()!=digest:
        raise ValueError("checkpoint identity")
    model.load_state_dict(load(raw),strict=True)
    return model.eval()

def native(grid,w,h):
    wh=np.array([w,h],dtype=np.float64)
    scale=128/max(w,h)
    return (grid.astype(np.float64)+.5-(128-wh*scale)/2)/scale-.5

@torch.inference_mode()
def infer(models,im):
    if im.mode!="L" or im.getexif().get(274,1)!=1 or im.getextrema()[1]==im.getextrema()[0]:
        raise ValueError("expected nonconstant upright grayscale")
    coarse,face,teeth=models
    base,_=decode(coarse,raster(im)[None])
    area=[SYMBOLS.index(k) for k in ("Li","LIT","UIA","UIT","LIA","Pog'")]
    incisors=[SYMBOLS.index(k) for k in ("UIT","LIA")]
    local=refine(face,raster(im,512)[None],base[:,area])
    second=refine(teeth,raster(im,768)[None],base[:,incisors],True)
    adjusted=apply(base,local,area,[.5,.5,1,0,0,.5])
    adjusted=apply(adjusted,second,incisors,[1,.5])
    return native(adjusted[0],*im.size)

def record(source_digest, size, xy):
    w,h=size
    if len(source_digest)!=32 or min(size)<=1 or xy.shape!=(29,2):
        raise ValueError("invalid training frame")
    if not (np.isfinite(xy).all() and (xy>=0).all() and (xy<=np.array([w,h])-1).all()):
        raise ValueError("out of frame")
    return source_digest+struct.pack("<ii",w,h)+xy.astype("<f4").tobytes()

def pack_training(models, approved, entries):
    """Trusted caller supplies reviewed source -> (width, height, raster digest) bindings."""
    if len(approved)!=48:
        raise ValueError("batch size")
    seen=set()
    rasters=set()
    result=bytearray()
    for src,img in entries:
        digest=hashlib.sha256(img.tobytes()).digest()
        if src in seen or digest in rasters or approved.get(src)!=(*img.size,digest):
            raise ValueError("training image binding")
        result.extend(record(src,img.size,infer(models,img)))
        seen.add(src)
        rasters.add(digest)
    if seen!=set(approved):
        raise ValueError("incomplete training input")
    return bytes(result)
