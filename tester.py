import pickle
import gzip
import requests
import shutil
import os
from tqdm.auto import tqdm

# make an HTTP request within a context manager
with requests.get("http://addresses.loyce.club/Bitcoin_addresses_LATEST.txt.gz", stream=True) as r:
    
    # check header to get content length, in bytes
    total_length = int(r.headers.get("Content-Length"))
    
    # implement progress bar via tqdm
    with tqdm.wrapattr(r.raw, "read", total=total_length, desc="")as raw:
    
        # save the output to a file
        with open(f"{os.path.basename(r.url)}", 'wb')as output:
            shutil.copyfileobj(raw, output)

location = os.path.join('database/utxoDump/')
with gzip.open('Bitcoin_addresses_LATEST.txt.gz', 'rb') as f_in:
    with open('Bitcoin_addresses_LATEST.txt', 'wb') as f_out:
        shutil.copyfileobj(f_in, f_out)
            for path, subdirs, files in os.walk(str(location)):
                for location in files:
                    f = os.path.join(path, location)
                    a.write(str(f) + os.linesep)

PIK = "00.pickle"

with open("Bitcoin_addresses_LATEST.txt") as file_in: # one P2PKH bitcoin address per line i.e starting with 1 dnt load other addresses 
    data = set()
    for line in file_in:
        dline = line.rstrip("\n")
        data.add(dline)
with open(PIK, "wb") as f:
    pickle.dump(data, f)