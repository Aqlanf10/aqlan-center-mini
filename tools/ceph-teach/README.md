# Mini Ceph Teach — offline research companion

This directory has no Next.js route, API, database migration or deployment hook.
It supports the private Windows training workstation. Keep the existing review
batch separate from the evaluation queue. Do not supply patient files.

## Synthetic checks

From a clean local checkout with Python, PyTorch CPU, safetensors, Pillow and NumPy,
run `python -B test_offline.py`. The tests use generated pixels and random network
weights. No checkpoint download is required.

On Windows with .NET Framework 4.8, run `powershell -File Test-Offline.ps1`.
It builds a disposable console executable with unusable training pins and runs
`--test` in a new temporary directory. The test exercises clicks before orientation,
zoom, explicit confirmation, unclear labels, hiding optional labels, encrypted
save/restore, rejection of a changed image binding and suggestion guards.
The repository's web CI does not exercise these Windows controls.

## Data boundary

The research installation uses three private SHA-256 pins in a separate Pins.cs
(Batch, Anchors, Snapshot as upper-case hex string constants), an existing
non-exportable user key and the authenticated ART2 training package. No keys,
private pins, training weights, source images, predictions or annotations belong
in this directory. Keep private material outside the checkout. An installation
without those dependencies must fail closed.

The frozen V3 predictor uses the channel order in inference.py. Load the three
verified safetensors with checkpoint() into Fine(), Local(6) and Local(2) in
channels-last memory format. Use the trusted intake manifest and pack_training()
on reviewed grayscale training rasters only. Bind the original SHA-256 to the
native dimensions and grayscale pixel digest before inference. Each 272-byte record
has 32 source digest bytes, two little-endian int32 dimensions, and 29 little-endian
float32 (x, y) pairs. The top-left pixel centre is (0, 0). Preserve orientation.
Protect the result with Windows current-user DPAPI and the batch seal before
installing it as training-anchors.dpapi. Never write an unprotected working copy
in the checkout. The UI and aggregate --audit mode use the same verified reader.

## Human review

Teach.cs and Personal.cs compile together with the local Pins class and references
to System.Drawing, System.Windows.Forms and System.Security. The training snapshot
is a single immutable DPAPI session in frozen-training. The live manual-v1 sessions
are append-only and excluded from fitting. A frozen V3 anchor is a prediction.
It does not supply the definition or ground truth for the Mini point.

The helper fits median clinician offsets in the oriented S–N coordinate system.
The image-level leave-one-out comparison holds each operator mark out of the offset fit,
but the image encoder has seen training images. This is an internal diagnostic.
The reference baseline uses median relative image coordinates. Unclear and
missing points do not participate. Show a suggestion only after eight examples,
lower mean error than the baseline and mean error at most 0.10 S–N lengths.
These are exploratory display filters and provide no clinical confidence guarantee.

The orange circle concerns the selected unmarked point on an unseen training
frame with confirmed right-facing orientation. Click to correct it or explicitly
confirm the proposal. A yellow point is provisional. No proposal is automatically
saved. Existing points and unclear marks suppress proposals. No clinical use.

Source for the training channel definitions: Khalid et al., Aariz v1,
https://doi.org/10.6084/m9.figshare.27986417.v1 (CC BY 4.0).
