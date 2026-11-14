"""Pré-carrega cuBLAS/cuDNN instalados via pip (wheels nvidia-*) para o CTranslate2.

O CTranslate2 (usado pelo faster-whisper) procura libcublas.so.12 e libcudnn*.so.9
pelo nome. Quando essas bibliotecas vêm de wheels pip (dependências do PyTorch cu128),
elas não estão no LD_LIBRARY_PATH. Carregá-las com RTLD_GLOBAL resolve sem exigir
configuração manual de ambiente.
"""

from __future__ import annotations

import ctypes
import glob
import importlib.util
import logging
import os

log = logging.getLogger(__name__)

_PACKAGES = ["nvidia.cuda_runtime", "nvidia.cublas", "nvidia.cudnn", "nvidia.cuda_nvrtc"]
_done = False


def preload() -> None:
    global _done
    if _done:
        return
    _done = True
    for pkg in _PACKAGES:
        try:
            spec = importlib.util.find_spec(pkg)
        except ModuleNotFoundError:
            spec = None
        if spec is None or not spec.submodule_search_locations:
            continue
        for base in spec.submodule_search_locations:
            libdir = os.path.join(base, "lib")
            # Ordem alfabética garante que libcudnn.so.9 venha antes dos sub-módulos.
            for so in sorted(glob.glob(os.path.join(libdir, "*.so*"))):
                try:
                    ctypes.CDLL(so, mode=ctypes.RTLD_GLOBAL)
                except OSError as exc:  # algumas libs dependem de outras ainda não carregadas
                    log.debug("não carregou %s: %s", so, exc)
