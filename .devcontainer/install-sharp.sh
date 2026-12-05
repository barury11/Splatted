#!/usr/bin/env bash
set -eu
python -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.8.0 torchvision==0.23.0
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT
curl -fLsS --retry 3 https://codeload.github.com/apple/ml-sharp/tar.gz/aed6527499ef91cba3b54c18d49a870f25947190 -o "$build_dir/sharp.tar.gz"
python -m pip install "$build_dir/sharp.tar.gz"

python -c 'from sharp.cli.predict import predict_image'
