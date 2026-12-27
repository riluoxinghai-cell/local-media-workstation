"""Optional gray-paper logit adjustment after frozen SAM 3 / local crop inference."""
from pathlib import Path
from zipfile import BadZipFile
from zlib import error as ZlibError
import cv2
import numpy as np
from backend.crop_learning import features

FOLDER=Path(__file__).resolve().parents[1]/'models/crop/SAM3_灰底外置权重'
WEIGHT=FOLDER/'gray_scale_v1.npz'


def applicable(rgb):
    if max(rgb.shape[:2])>1280:return False
    a=rgb[::6,::6].astype('int16')
    median=np.median(a,axis=(0,1))
    return 90<=median.mean()<=180 and np.ptp(median)<18 and (np.ptp(a,axis=2)<21).mean()>.68


def descriptors(rgb,sel):
    # Learn the difference between neutral cast shadows and plant pigmentation.
    a=rgb.astype(np.int16)
    r,g,b=a.transpose(2,0,1)
    ref=np.median(a[::6,::6],axis=(0,1)).astype(np.int16)
    residual=a-ref
    extra=[np.ptp(residual,axis=2)*2,(r-b)*2+24,(g-b)*3+32,
           (r-g)*3+96,residual[:,:,1]+128]
    for channel in (r-b,g-b):
        c=np.clip(channel+96,0,255).astype('uint8')
        for size in (7,27):
            extra.append(cv2.morphologyEx(c,cv2.MORPH_TOPHAT,np.ones((size,size),np.uint8)).astype('int16')*3)
    return np.column_stack([features(rgb,sel)]+[np.clip(c[sel],0,255).astype('uint8')//4 for c in extra])


def predict(rgb,base,scores,scale=1.,sam=None):
    if scale==0 or not base.any():return base
    zone=cv2.dilate(base.astype('uint8'),np.ones((181,181),np.uint8))>0
    x=descriptors(rgb,zone)
    logit=scores[np.arange(x.shape[1]),x].sum(1)
    prior=np.where(base[zone],1.,-1.)
    if sam is not None and 0<sam.mean()<.45:
        prior+=.65*sam[zone]
    out=np.zeros_like(base)
    out[zone]=prior+scale*logit>0
    n,labels,stats,_=cv2.connectedComponentsWithStats(out.astype('uint8'))
    attached=np.bincount(labels[base],minlength=n)>0
    keep=(stats[:,4]>=18)&attached
    keep[0]=False
    result=keep[labels]
    # Keep narrow detached extremities away from the bulky seed and its shadow.
    core=cv2.erode(base.astype("uint8"),cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(13,13)))
    far=cv2.dilate(core,np.ones((45,45),np.uint8))==0
    result |= base & far
    if .38*base.sum()<=result.sum()<=1.9*base.sum():return result
    return base


def _load_legacy(rgb, base, sam=None):
    if not WEIGHT.is_file() or not applicable(rgb):
        return base
    try:
        with WEIGHT.open('rb') as stream, np.load(stream, allow_pickle=False) as f:
            scores = f['scores']
            scale = float(f['scale'].item())
    except (OSError, EOFError, ValueError, TypeError, KeyError, BadZipFile, ZlibError):
        return base
    if (scores.shape != (23, 64) or scores.dtype.kind not in 'fiu'
            or not np.isfinite(scores).all() or not 0 < scale <= 2):
        return base
    return predict(rgb, base, scores, scale, sam)


def apply_with_version(rgb, base, sam=None):
    prior = _load_legacy(rgb, base, sam)
    if prior is base:
        return base, None
    from backend import bg_refine
    refined, version = bg_refine.apply(rgb, prior, 'dark_gray')
    if version is not None and refined is not prior:
        return refined, version
    return prior, 'v1'


def apply(rgb, base, sam=None):
    return apply_with_version(rgb, base, sam)[0]


