#!/usr/bin/env python3
"""One question to the recorder that serve.py keeps running: as recorder.c is called, <connections.tsv> <method> <JSON arguments>."""
import os, socket, sys

s = socket.socket(socket.AF_UNIX)
s.connect(os.environ['FLOWS_SOCK'])
s.sendall(f'["{sys.argv[2]}", {sys.argv[3]}]\n'.encode())
print(s.makefile().readline(), end='')
