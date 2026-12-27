"""Local chroma mattes for rice photographs. Keep all separated specimens."""
from pathlib import Path
from functools import lru_cache
import cv2
import numpy as np


def square(n):
    return np.ones((n,n),np.uint8)


def clean(core, weak, minimum):
    # Retain low-contrast filaments only near a connected foreground object.
    _, labels, stats, _ = cv2.connectedComponentsWithStats(core.astype('uint8'))
    keep=stats[:,4]>=minimum
    keep[0]=False
    base=keep[labels]
    
    return base | (weak & cv2.dilate(base.astype('uint8'),square(5)).astype(bool))




EDGE_MODEL=Path(__file__).resolve().parents[1]/'models/rice_edge.npz'


@lru_cache(maxsize=1)
def _load_model(path,mtime):
    with np.load(path,allow_pickle=False) as weights:
        matrix=weights['scores']
        if matrix.shape!=(11,64) or not np.isfinite(matrix).all():
            raise ValueError('Invalid edge model')
        return matrix


def edge_model():
    if EDGE_MODEL.is_file():
        return _load_model(EDGE_MODEL,EDGE_MODEL.stat().st_mtime_ns)


def edge_features(rgb, select):
    r,g,b=cv2.split(rgb)
    gray=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY)
    diff=cv2.subtract(b,r)
    features=[c[select] for c in (r,g,b,diff,cv2.subtract(b,g))]
    for n in (5,15):
        for c,op in ((diff,cv2.MORPH_BLACKHAT),(gray,cv2.MORPH_TOPHAT),(r,cv2.MORPH_TOPHAT)):
            features.append(cv2.morphologyEx(c,op,square(n))[select])
    return np.column_stack(features).astype(np.float32)


def extend_filaments(rgb,base,model):
    # Restrict inference to a halo. Background texture cannot start a new object.
    if not base.any():return base
    zone=cv2.dilate(base.astype('uint8'),square(41)).astype(bool) & ~base
    if not zone.any():return base
    bins=edge_features(rgb,zone).astype(np.uint8)//4
    pred=model[np.arange(bins.shape[1]),bins].sum(axis=1)
    proposal=base.copy()
    proposal[zone]=pred>0
    _,labels=cv2.connectedComponents(proposal.astype('uint8'))
    linked=np.zeros(labels.max()+1,bool)
    linked[labels[base]]=True
    result=linked[labels]
    # A large jump indicates out-of-distribution fabric or a label.
    return result if result.sum()<=1.65*base.sum() else base


def blue(rgb, tags=True, learned=True):
    h,w=rgb.shape[:2]
    r,g,b=cv2.split(rgb)
    # Blue excess drops at translucent white roots and yellow-green tips.
    diff=cv2.subtract(b,r)
    bg=np.median(diff[::6,::6])
    threshold=min(48,max(15,bg*.34))
    neutral=diff.astype(np.int16)*3 < b.astype(np.int16)+9
    core=((diff<threshold)&neutral)|(g.astype(np.int16)>b.astype(np.int16)+3)
    contrast=cv2.morphologyEx(diff,cv2.MORPH_BLACKHAT,square(13))
    core |= neutral & (contrast>max(24,bg*.35)) & (diff<bg*.75)
    if tags:
        scale=min(1,800/max(w,h))
        sw,sh=round(w*scale),round(h*scale)
        small=cv2.resize(core.astype('uint8'),(sw,sh),interpolation=cv2.INTER_AREA)
        broad=cv2.morphologyEx(small,cv2.MORPH_OPEN,square(max(3,min(sh,sw)//30)))
        contours,_=cv2.findContours(broad,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours:
            (x,y),(a,c),angle=cv2.minAreaRect(contour)
            if (cv2.contourArea(contour)>max(.012*sw*sh,.4*a*c)
                    and (abs(x/sw-.5)>.21 or abs(y/sh-.5)>.25)):
                box=cv2.boxPoints(((x/scale,y/scale),((a+8)/scale,(c+8)/scale),angle))
                cv2.fillConvexPoly(core.view('uint8'),np.int32(box),0)
    weak=((diff<threshold*1.45)|(contrast>max(14,bg*.18))) & (diff.astype(np.int16)*2 < b.astype(np.int16)+8)
    base=clean(core,weak,max(4,round(w*h*.000022)))
    model=edge_model() if learned and min(h,w)>=300 and max(h,w)<=5400 else None
    return extend_filaments(rgb,base,model) if model is not None else base


def panels(rgb, pink=False):
    h,w=rgb.shape[:2]
    r,g,b=rgb.astype('int16').transpose(2,0,1)
    backing=((r-g>26)&(b>=g-28)) if pink else ((b-r>25)&(b>=g-5))
    regions=cv2.morphologyEx(backing.astype('uint8'),cv2.MORPH_CLOSE,square(5))
    contours,_=cv2.findContours(regions,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
    mask=np.zeros((h,w),bool)
    count=0
    for c in contours:
        x,y,a,d=cv2.boundingRect(c)
        if a*d<.006*w*h or cv2.contourArea(c)<.36*a*d: continue
        inside=np.zeros((d,a),np.uint8)
        cv2.drawContours(inside,[cv2.convexHull(c)-[x,y]],-1,1,-1)
        inside=cv2.erode(inside,square(7 if pink else 3),borderValue=0)
        part=rgb[y:y+d,x:x+a]
        if pink:
            delta=cv2.subtract(part[:,:,0],part[:,:,1])
            med=np.median(delta[inside>0]) if inside.any() else 0
            core=(delta<max(18,.51*med))|(part[:,:,0]<np.median(part[:,:,0])*.58)
            fg=clean(core & (inside>0),delta<med*.72,max(6,a*d//5000))
        else:
            fg=blue(part)
        mask[y:y+d,x:x+a] |= fg & (inside>0)
        count+=1
    return mask,count


def specimen(rgb, tags=False):
    """Estimate local paper colour independently for each crop."""
    r,g,b=cv2.split(rgb)
    br,bg,bb=np.median(rgb[::4,::4],axis=(0,1))
    if bb-br>53:
        return blue(rgb,tags),'蓝底'
    if br-bg>33:
        d=cv2.subtract(r,g)
        core=(d<.55*(br-bg))|(r<br*.64)|(g>bg+50)
        weak=(d<.73*(br-bg))|(r<br*.75)
        return clean(core,weak,max(3,r.size//25000)),'粉底'
    chroma=r.astype('int16')-b.astype('int16')-(br-bb)
    gray=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY)
    width=max(7,round(min(r.shape)*.05)|1)
    ridge=cv2.morphologyEx(gray,cv2.MORPH_TOPHAT,square(width))
    dark=cv2.morphologyEx(gray,cv2.MORPH_BLACKHAT,square(width))
    core=(chroma>19)|(g<bg-42)|(ridge>21)|(dark>29)
    weak=(chroma>10)|(g<bg-27)|(ridge>11)|(dark>18)
    return clean(core,weak,max(5,r.size//9000)),'浅底'


def contact_sheet(rgb, normal):
    # Source contact sheets have four columns, 198-pixel rows and a title.
    h,w=rgb.shape[:2]
    mask=np.zeros((h,w),bool)
    count=0
    for y in range(54,h-150,198):
        for center in range(130,w,260):
            half=120 if normal else 80
            x=center-half
            tile=rgb[y:y+160,x:x+2*half]
            if tile.std()<5: continue
            m,_=specimen(tile,normal)
            mask[y:y+160,x:x+2*half]=m
            count+=1
    return mask,count








