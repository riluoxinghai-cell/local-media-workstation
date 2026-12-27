"""Offline foreground classifier. Only explicitly painted pixels are labels."""
from pathlib import Path
import os
import hashlib
import json
import uuid
import cv2
import numpy as np
from PIL import Image

ROOT=Path(__file__).resolve().parents[1]
MODELS=ROOT/'models/crop'
DATA=ROOT/'local/crop-learning'
NAMES={'blue':'蓝底','pink':'粉底','gray':'灰底'}


def background(rgb):
    a=rgb[::6,::6].astype(np.int16)
    r,g,b=a.transpose(2,0,1)
    if ((b-r>53)&(b>=g-6)).mean()>.60:return 'blue'
    if ((r-g>32)&(b>=g-30)).mean()>.60:return 'pink'
    if ((a.max(2)-a.min(2)<46)&(g>65)).mean()>.68:return 'gray'
    return None


def features(rgb,sel):
    r,g,b=cv2.split(rgb)
    gray=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY)
    cols=[c[sel] for c in (r,g,b)]
    for a,z in ((r,b),(g,b),(r,g)):
        cols.append(np.clip(a[sel].astype('int16')-z[sel]+128,0,255))
    for n in (5,17):
        kernel=np.ones((n,n),np.uint8)
        for c in (gray,r):
            for op in (cv2.MORPH_TOPHAT,cv2.MORPH_BLACKHAT):
                cols.append(cv2.morphologyEx(c,op,kernel)[sel])
    return (np.column_stack(cols)//4).astype(np.uint8)


def fit(x,y,w,initial=None,epochs=6):
    model=np.zeros((x.shape[1],64),np.float32) if initial is None else initial.copy()
    logits=model[np.arange(x.shape[1]),x].sum(1).astype(float)
    for _ in range(epochs):
        for i,v in enumerate(x.T.copy()):
            p=1/(1+np.exp(-np.clip(logits,-18,18)))
            grad=np.bincount(v,w*(y-p),minlength=64)
            hess=np.bincount(v,w*p*(1-p),minlength=64)
            delta=.48*np.clip(grad/(hess+10),-2,2)
            model[i]+=delta
            logits+=delta[v]
    return model


def atomic_npz(path,**kw):
    path.parent.mkdir(parents=True,exist_ok=True)
    tmp=path.with_name(uuid.uuid4().hex+'.npz')
    np.savez_compressed(tmp,**kw)
    os.replace(tmp,path)


def load(kind,folder=None):
    if kind not in NAMES:return None
    path=(folder or MODELS)/(kind+'.npz')
    if not path.exists():return None
    with np.load(path,allow_pickle=False) as data:
        m=data['scores']
        if m.shape!=(14,64) or not np.isfinite(m).all():raise ValueError('模型权重损坏')
        return m


def tiles(shape):
    h,w=shape
    for y in range(0,h,768):
        for x in range(0,w,768):
            l,t=max(0,x-18),max(0,y-18)
            yield (np.s_[t:y+786,l:x+786],np.s_[y:y+768,x:x+768],
                   np.s_[y-t:y-t+min(h-y,768),x-l:x-l+min(w-x,768)])


def refine(rgb,base,model):
    if model is None or not base.any():return base
    zone=cv2.dilate(base.astype('uint8'),np.ones((43,43),np.uint8))>0
    candidate=base.copy()
    for halo,inner,local in tiles(base.shape):
        if not zone[inner].any():continue
        sel=np.zeros(zone[halo].shape,bool)
        sel[local]=zone[inner]
        x=features(rgb[halo],sel)
        score=model[np.arange(14),x].sum(1)
        old=base[inner][zone[inner]]
        candidate[inner][zone[inner]]=np.where(old,score>-2,score>0)
    _,labels=cv2.connectedComponents(candidate.astype('uint8'))
    keep=np.zeros(labels.max()+1,bool)
    keep[labels[base]]=True
    keep[0]=False
    result=keep[labels]
    if (base & ~result).sum()>.48*base.sum():result|=base
    if result.sum()>1.65*base.sum():return base
    return result


def save_feedback(rgb,mask,strokes,kind,folder=None):
    if kind not in NAMES or rgb.shape[:2]!=mask.shape or mask.shape!=strokes.shape:
        raise ValueError('背景或尺寸不匹配')
    if not np.isin(strokes,[0,1,2]).all() or not strokes.any():
        raise ValueError('请先用画笔修正')
    folder=folder or DATA
    key=hashlib.sha256(str(rgb.shape).encode()+rgb.tobytes()).hexdigest()
    dest=folder/'labels'/kind/(key+'.npz')
    if dest.exists():
        with np.load(dest,allow_pickle=False) as f:
            prior=f['strokes']
        strokes=np.where(strokes,strokes,prior).astype('uint8')
    mask=np.where(strokes,strokes==1,mask)
    xs=[];ys=[]
    for halo,inner,local in tiles(mask.shape):
        if not strokes[inner].any():continue
        sel=np.zeros(strokes[halo].shape,bool)
        sel[local]=strokes[inner]>0
        xs.append(features(rgb[halo],sel))
        ys.append((strokes[inner][strokes[inner]>0]==1).astype('uint8'))
    x,y=np.vstack(xs),np.concatenate(ys)
    take=np.random.default_rng(0).choice(len(y),min(len(y),12000),replace=False)
    out=folder/'已修正'/(key+'.png')
    out.parent.mkdir(parents=True,exist_ok=True)
    im=Image.fromarray(rgb)
    im.putalpha(Image.fromarray(mask.astype('uint8')*255))
    tmp=out.with_suffix('.tmp')
    im.save(tmp,format='PNG')
    tmp.replace(out)
    atomic_npz(dest,x=x[take],y=y[take],strokes=strokes)
    return out


def evaluate(model,validation):
    hit=fp=pos=0
    for rgb,base,truth in zip(validation['rgb'],validation['base'],validation['truth']):
        result=refine(rgb,base,model)
        hit+=int((result&truth).sum())
        fp+=int((result&~truth).sum())
        pos+=int(truth.sum())
    return hit/max(1,pos+fp),hit/max(1,hit+fp)


def retrain(kind,folder=None,models=None):
    folder=folder or DATA
    models=models or MODELS
    active=load(kind,models)
    if active is None:raise ValueError('请先训练基础权重')
    files=sorted((folder/'labels'/kind).glob('*.npz'))
    if not files:raise ValueError('没有人工修正样本')
    with np.load(folder/(kind+'_replay.npz'),allow_pickle=False) as f:
        replay={k:f[k] for k in f.files}
    xs=[];ys=[]
    for path in files:
        with np.load(path,allow_pickle=False) as f:
            xs.append(f['x']);ys.append(f['y'])
    x,y=np.vstack(xs),np.concatenate(ys)
    w=np.full(len(y),min(40.,15000/len(y)))
    candidate=fit(np.vstack([x,replay['x']]),np.r_[y,replay['y']],
                  np.r_[w,replay['w']],initial=replay['initial'],epochs=3)
    before,after=[evaluate(m,replay) for m in (active,candidate)]
    def loss(m):
        s=m[np.arange(14),x].sum(1)
        return float(np.logaddexp(0,s*(1-2*y.astype(float))).mean())
    old,new=loss(active),loss(candidate)
    accepted=after[0]>=before[0]-.004 and after[1]>=before[1]-.008 and new<old
    stats=dict(kind=kind,images=len(files),labels=len(y),before=before,after=after,
               old_loss=old,new_loss=new,accepted=accepted)
    if accepted:
        atomic_npz(models/(kind+'_previous.npz'),scores=active)
        atomic_npz(models/(kind+'.npz'),scores=candidate)
    with (folder/'history.jsonl').open('a',encoding='utf8') as f:
        print(json.dumps(stats),file=f)
    return stats



