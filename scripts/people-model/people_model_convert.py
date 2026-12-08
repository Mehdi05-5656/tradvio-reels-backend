"""The person-outline model for the room finishing, from MediaPipe's file to ONNX (run once; the result is committed).

  1. python -m tf2onnx.convert --tflite selfie_segmentation.tflite --output raw14.onnx --opset 14
     (MediaPipe 0.10.21, mediapipe/modules/selfie_segmentation/selfie_segmentation.tflite, Apache-2.0,
      sha256 9ee168ec7c8f2a16c56fe8e1cfbc514974cbbb7e434051b455635f1bd1462f5c; the general model, 256 x 256)
  2. python people_model_convert.py raw14.onnx people.onnx

tf2onnx leaves ONE operation unconverted: MediaPipe's own TFL_Convolution2DTransposeBias, the last layer (16
channels at 128 x 128 to 1 channel at 256 x 256: a 2 x 2 transposed convolution, stride 2, with a bias). Step 2 writes
it as ONNX's ConvTranspose. The output is then (1, 1, 256, 256): the same numbers in the same order as MediaPipe's
(1, 256, 256, 1). Checked against MediaPipe itself by people_model_check.py."""
import sys, onnx, numpy as np
from onnx import helper, numpy_helper
src, dst = sys.argv[1], sys.argv[2]
m = onnx.load(src); g = m.graph
init = {i.name: i for i in g.initializer}; by_out = {o: n for n in g.node for o in n.output}
custom = [n for n in g.node if n.op_type == "TFL_Convolution2DTransposeBias"]; assert len(custom) == 1, custom
c = custom[0]; x, wname, bname = c.input
w = numpy_helper.to_array(init[wname]); b = numpy_helper.to_array(init[bname])
assert w.shape == (1, 2, 2, 16) and b.shape == (1,), (w.shape, b.shape)          # out, kh, kw, in
tr = by_out[x]; assert tr.op_type == "Transpose" and list(helper.get_attribute_value(tr.attribute[0])) == [0, 2, 3, 1], tr   # NCHW -> NHWC, only for the custom op
assert sum(x in n.input for n in g.node) == 1
w2 = numpy_helper.from_array(np.ascontiguousarray(w.transpose(3, 0, 1, 2)), "people_up_w")   # ONNX: in, out, kh, kw
b2 = numpy_helper.from_array(b, "people_up_b")
up = helper.make_node("ConvTranspose", [tr.input[0], "people_up_w", "people_up_b"], list(c.output), name="segment", kernel_shape=[2, 2], strides=[2, 2])
at = list(g.node).index(c); g.node.remove(c); g.node.insert(at, up); g.node.remove(tr)
used = {i for n in g.node for i in n.input}
for i in [i for i in g.initializer if i.name not in used]: g.initializer.remove(i)
g.initializer.extend([w2, b2])
out = g.output[0]; d = out.type.tensor_type.shape.dim; assert [q.dim_value for q in d] == [1, 256, 256, 1]
d[1].dim_value, d[2].dim_value, d[3].dim_value = 1, 256, 256
for o in [o for o in m.opset_import if o.domain not in ("", "ai.onnx")]: m.opset_import.remove(o)
del g.value_info[:]
m.producer_name = "tf2onnx + people_model_convert.py"; m.doc_string = "MediaPipe selfie segmentation (general), Apache-2.0"
onnx.checker.check_model(m); onnx.save(m, dst)
print("saved", dst, "ir", m.ir_version, "opset", [(o.domain, o.version) for o in m.opset_import], "nodes", len(g.node))
