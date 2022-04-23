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
    import requests
    from bitcoin import *
    import random

except ImportError: 
	import subprocess
	subprocess.check_call(["python3", '-m', 'pip', 'install', 'base58==1.0.0'])
	subprocess.check_call(["python3", '-m', 'pip', 'install', 'ecdsa==0.13'])
	subprocess.check_call(["python3", '-m', 'pip', 'install', 'requests==2.19.1'])
	import base58
	import ecdsa
	import requests

def urlDownloads():
	def download_url(url):
		print("downloading: ",url)
		# assumes that the last segment after the / represents the file name
		# if url is abc/xyz/file.txt, the file name will be file.txt
		file_name_start_pos = url.rfind("/") + 1
		file_name = url[file_name_start_pos:]
		location = 'database/utxoDump/'
 
		r = requests.get(url, stream=True)
		if r.status_code == requests.codes.ok:
			with open(location + file_name, 'wb') as f:
				for data in r:
					f.write(data)
		return url

	urls = ["https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/00.pickle"
			]
	# Run 5 multiple threads. Each call will take the next element in urls list
	results = ThreadPool(5).imap_unordered(download_url, urls)
	for r in results:
		print(r)