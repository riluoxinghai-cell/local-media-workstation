"""Local pink-background refinement, optional OpenCV random forest."""
import cv2
import numpy as np


def features(rgb, domain, level):
    r,g,b = rgb.astype(np.float32).transpose(2,0,1)
    R,G,B = np.median(rgb[::5,::5],axis=(0,1)).astype(np.float32)
    d = g - r*(G/max(R,1))
    planes = [r,g,b,g-r,b-r,g-b,d,b-r*(B/max(R,1))]
    if level >= 2:
        for c in (d,g):
            for n in (3,9,25):
                planes.append(c-cv2.blur(c,(n,n)))
            for n in (3,7):
                k = np.ones((n,n),np.uint8)
                planes.extend([cv2.dilate(c,k),cv2.erode(c,k)])
    if level >= 3:
        for n in (5,11):
            k = np.eye(n,dtype=np.uint8)
            lines = [k,k[::-1].copy(),np.ones((1,n),np.uint8),np.ones((n,1),np.uint8)]
            planes.append(np.maximum.reduce([cv2.morphologyEx(d,cv2.MORPH_OPEN,t) for t in lines]))
            planes.append(np.maximum.reduce([cv2.filter2D(d,-1,t.astype(np.float32)/n) for t in lines]))
    return np.column_stack([x[domain] for x in planes])


def predict(rgb, prior, forest, level):
    domain = cv2.dilate(prior.astype('uint8'),np.ones((91,91),np.uint8))>0
    if not domain.any():
        return prior
    x = features(rgb,domain,level)
    votes = forest.getVotes(x,0)[1:].astype(np.float32)
    prob = np.zeros(prior.shape,np.float32)
    prob[domain] = votes[:,1]/np.maximum(votes.sum(axis=1),1)
    pred = prob >= .5
    if level >= 3:
        # Keep faint segments supported by adjacent high confidence predictions.
        near = cv2.dilate(pred.astype('uint8'),np.ones((5,5),np.uint8))>0
        pred |= (prob>=.3) & near & prior
    n,labels,stats,_ = cv2.connectedComponentsWithStats(cv2.dilate(pred.astype('uint8'),np.ones((5,5),np.uint8)))
    anchor = np.bincount(labels[prior],minlength=n)
    keep = (anchor>=10) & (stats[:,4]>=55)
    keep[0] = False
    pred &= keep[labels]
    return pred

class Forest:
    """Packed OpenCV trees for workstations without cv2.ml."""
    def __init__(self,path):
        with np.load(path,allow_pickle=False) as f:
            nodes,roots=f['nodes'],f['roots']
            self.level=int(f['level'].item())
        if self.level!=3 or roots.shape!=(24,) or nodes.ndim!=2 or nodes.shape[1]!=5 or not np.isfinite(nodes).all():
            raise ValueError('invalid pink adapter')
        self.var,_,self.left,self.right,self.cls=nodes.astype(np.int32).T
        self.threshold=nodes[:,1]
        self.roots=roots.astype(np.int32)
        if (np.any(self.var<0) or np.any(self.var>=26) or
            any(np.any((ix<0)|(ix>=len(nodes))) for ix in (self.left,self.right,self.roots))):
            raise ValueError('bad tree index')

    def getVotes(self,x,flags):
        out=np.zeros((len(x)+1,2),np.int32)
        for start in range(0,len(x),4096):
            batch=x[start:start+4096]
            ix=np.broadcast_to(self.roots,(len(batch),len(self.roots)))
            row=np.arange(len(batch))[:,None]
            for _ in range(12):
                le=batch[row,self.var[ix]]<=self.threshold[ix]
                ix=np.where(le,self.left[ix],self.right[ix])
            cls=self.cls[ix]
            if not np.isin(cls,[0,1]).all():
                raise ValueError('invalid tree')
            out[start+1:start+1+len(batch),1]=cls.sum(axis=1)
        out[:,0]=len(self.roots)-out[:,1]
        return out

def mend(pred,rgb):
    # Short endpoint gaps only. A strand continuing on both sides is not an endpoint.
    n,lab,st,_=cv2.connectedComponentsWithStats(pred.astype('uint8'))
    good=pred & (st[:,4][lab]>=12)
    if good.sum()==0 or np.unique(lab[good]).size<2:
        return pred.copy()
    seeds=np.where(good,lab,0).astype('float32')
    k=np.ones((11,11),np.uint8)
    lo=cv2.erode(np.where(good,seeds,1e6).astype('float32'),k)
    hi=cv2.dilate(seeds,k)
    y,x=np.where(good & (hi>lo))
    result=pred.astype('uint8')
    pairs={}
    for cy,cx in zip(y,x):
        ds=(y-cy)**2+(x-cx)**2
        ds[lab[y,x]==lab[cy,cx]]=999
        j=ds.argmin()
        if ds[j]>29:continue
        pair=tuple(sorted((lab[cy,cx],lab[y[j],x[j]])))
        if pair not in pairs or pairs[pair][0]>ds[j]:
            pairs[pair]=(ds[j],np.array([cx,cy]),np.array([x[j],y[j]]))
    def aligned(a,b):
        x,y=a
        yy,xx=np.where(lab[max(0,y-9):y+10,max(0,x-9):x+10]==lab[y,x])
        d=np.column_stack((xx+max(0,x-9),yy+max(0,y-9)))-a
        d=d[(d*d).sum(1)>=16]
        return len(d)>=4 and np.mean((d@(a-b))>0)>.9 and d.mean(0)@(a-b)>.70*np.linalg.norm(d.mean(0))*np.linalg.norm(a-b)
    for _,a,b in pairs.values():
        if aligned(a,b) and aligned(b,a):
            mid=rgb[tuple(((a+b)//2)[::-1])].astype(float)
            if mid[1]-.45*mid[0]>5:
                cv2.line(result,tuple(a),tuple(b),1,1)
    return result>0


def connected(pred, prior, rgb):
    pred=mend(pred,rgb)
    # Rejoin thin fragments only inside a connected original strand.
    n,lab,st,_=cv2.connectedComponentsWithStats(pred.astype('uint8'))
    if n<=1:
        return prior
    _,original,ost,_=cv2.connectedComponentsWithStats(prior.astype('uint8'))
    radius=cv2.distanceTransform(prior.astype('uint8'),cv2.DIST_L2,5)
    near=cv2.dilate(pred.astype('uint8'),np.ones((9,9),np.uint8))>0
    supported=prior & near & (radius<=2.2)
    # Retain extra pixels only around a real break between two fragments.
    valid=np.where((st[:,4][lab]>=10)&pred,lab,0).astype(np.float32)
    kernel=np.ones((13,13),np.uint8)
    lo=cv2.erode(np.where(valid>0,valid,1e6).astype(np.float32),kernel)
    hi=cv2.dilate(valid,kernel)
    left=cv2.erode(np.where(original>0,original,1e6).astype(np.float32),kernel)
    right=cv2.dilate(original.astype(np.float32),kernel)
    result=pred | (supported & (hi>lo) & (left==right))
    # Preserve plausible detached seedlings even if the forest rejected them.
    r,g,b=rgb.astype(np.int16).transpose(2,0,1)
    plant=((r-b>28)&(g-b>16)&(g>55)) | ((g-r>12)&(g-b>15))
    hits=np.bincount(original[plant],minlength=len(ost))
    overlap=np.bincount(original[result],minlength=len(ost))
    keep=(ost[:,4]>=45)&(hits>=np.maximum(14,.22*ost[:,4]))&(overlap<.5*ost[:,4])
    keep[0]=False
    result |= keep[original]
    _,labels,stats,_=cv2.connectedComponentsWithStats(result.astype('uint8'))
    result &= (stats[:,4][labels]>=10)
    if not .65*prior.sum()<=result.sum()<=1.4*prior.sum():
        return prior
    return result
