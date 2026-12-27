from io import BytesIO
import unittest

import numpy as np

from backend import blue_mesh
from backend.bg_refine import Forest


def packed(bg='blue', **weights):
    buf = BytesIO()
    np.savez(buf, bg=bg, nodes=np.zeros((1,5)), roots=np.array([0]), level=3, **weights)
    buf.seek(0)
    return Forest(buf, expected_bg=bg)


class MeshTests(unittest.TestCase):
    def setUp(self):
        self.w = np.zeros(blue_mesh.FEATURES)
        self.rgb = np.full((640,640,3), [28,100,175], np.uint8)
        self.m = np.zeros((640,640),bool)
        self.m[200:350,200:350] = True
        self.m[100:200,250:253] = True
        self.rgb[self.m] = [170,140,85]

    def test_weights_optional_and_typed(self):
        self.assertIsNone(packed().blue_mesh)
        np.testing.assert_array_equal(packed(blue_mesh_v1=self.w).blue_mesh,self.w)
        for bg,w in [('pink',self.w),('blue',self.w[:-1]),('blue',self.w+np.nan)]:
            with self.assertRaises(ValueError):
                packed(bg,blue_mesh_v1=w)
        with self.assertRaises(ValueError):
            packed(blue_mesh_v1=self.w,blue_shadow_v1=np.ones(16))

    def test_no_action_on_unusable_masks(self):
        for m in [~np.zeros_like(self.m), np.zeros_like(self.m), self.m[:500]]:
            self.assertIs(blue_mesh.apply(None,m,self.w),m)

    def test_features_have_finite_columns(self):
        band,x = blue_mesh.features(self.rgb,self.m)
        self.assertEqual(x.shape,(int(band.sum()),blue_mesh.FEATURES))
        self.assertTrue(np.isfinite(x).all())

    def test_spots_do_not_trigger_whole_image_edit(self):
        self.rgb[200:202,245:247] = [20,80,180]
        self.w[1] = 2
        self.w[-1] = -1
        np.testing.assert_array_equal(blue_mesh.apply(self.rgb,self.m,self.w),self.m)

    def test_edge_strip_preserves_tip(self):
        self.m[347:350,208:340] = True
        self.rgb[347:350,208:340] = [27,78,190]
        self.w[1] = 2
        self.w[-1] = -1
        result = blue_mesh.apply(self.rgb,self.m,self.w)
        self.assertTrue(result[100:200,250:253].all())
        self.assertFalse(result[349,275])
        self.assertTrue(result[300,275])


