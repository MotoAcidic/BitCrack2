#BitCrack 2 Selection Menu
# Made with random thoughts if this could work by MotoAcidic (TFinch)

try:
    import sys
    import os
    import pickle
    import time
    import hashlib
    import binascii
    import multiprocessing
    import time
    import email, smtplib, ssl
    from ellipticcurve.privateKey import PrivateKey
    from multiprocessing import Process, Queue
    from multiprocessing.pool import ThreadPool
    from email import encoders
    from email.mime.base import MIMEBase
    from email.mime.multipart import MIMEMultipart
    from email.mime.text import MIMEText
    import threading
    import base58
    import ecdsa
    import requests
    from bitcoin import *
    import random
    import os

except ImportError: 
    import subprocess
    subprocess.check_call(["python3", '-m', 'pip', 'install', 'base58==1.0.0'])
    subprocess.check_call(["python3", '-m', 'pip', 'install', 'ecdsa==0.13'])
    subprocess.check_call(["python3", '-m', 'pip', 'install', 'requests==2.19.1'])
    import base58
    import ecdsa
    import requests

def eula():
    print("[1] You agree that the Owner takes no Responsibility for the actions you perform with this program. ")
    print("[0] Exit")

def menu():
    print("[1] Use local DataBase for checking balances. (FAST) ")
    print("[2] Use api for checking balances. (SLOW) ")
    print("[0] Exit")

eula()
eulaOptions = int(input("Press 1 to Agree or 0 to Exit. "))

while eulaOptions != 0:
    if eulaOptions == 1:
        print("Thank you for not being stupid.")
        menu()
        menuOptions = int(input("Choose the cracking option to proced with. "))
        if menuOptions == 1:
            #import localDB
            exec(open('localDB.py').read())
            exit
        elif menuOptions == 2:
            #import api
            exec(open('api.py').read())
            exit
    elif eulaOptions == 0:
        print("Wrong answer peon")
        exit