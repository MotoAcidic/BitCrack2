import requests
from multiprocessing.pool import ThreadPool
 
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
 
 
urls = ["https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/00.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/01.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/02.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/03.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/04.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/05.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/06.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/07.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/08.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/09.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/10.pickle",
        "https://github.com/Vuln-Testing/utxodump/raw/master/FEB-07-2020/11.pickle"
        ]
 
# Run 5 multiple threads. Each call will take the next element in urls list
results = ThreadPool(5).imap_unordered(download_url, urls)
for r in results:
    print(r)