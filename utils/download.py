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
	import requests

from tqdm import tqdm
from urllib.parse import urlparse
import enlighten

url = ["https://github.com/Isaacdelly/Plutus/raw/master/database/MAR_23_2019/00.pickle",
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

# Should be one global variable
MANAGER = enlighten.get_manager()

a = urlparse(url)
fname = os.path.basename(a.path)
location = 'database/utxoDump/'

r = requests.get.getlist(url)
assert r.status_code == 200, r.status_code
dlen = int(r.headers.get('Content-Length', '0')) or None

with MANAGER.counter(color = 'green', total = dlen and math.ceil(dlen / 2 ** 20), unit = 'MiB', leave = False) as ctr, \
     open(fname, 'wb', buffering = 2 ** 24) as f:
    for chunk in r.iter_content(chunk_size = 2 ** 20):
        print(chunk[-16:].hex().upper())
        f.write(chunk)
        ctr.update()