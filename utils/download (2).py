try:
    import sys
    import os
    import time
    import multiprocessing
    import time
    from multiprocessing import Process, Queue
    from multiprocessing.pool import ThreadPool
    import threading
    import requests



except ImportError: 
	import subprocess
	subprocess.check_call(["python3", '-m', 'pip', 'install', 'requests==2.19.1'])
	import requests, enlighten

from tqdm import tqdm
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

urls2019 = ["https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/00.pickle",
			"https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/01.pickle",
			"https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/02.pickle",
			"https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/03.pickle",
			"https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/04.pickle",
			"https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/05.pickle",
			"https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/06.pickle",
			"https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/07.pickle",
			"https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/08.pickle",
			"https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/09.pickle"
		]
# Run 5 multiple threads. Each call will take the next element in urls list
results = ThreadPool(1).imap_unordered(download_url, urls2019)

for r in results:
	print(r)