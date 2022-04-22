import os
import wget
databaseFolder = r'database'
DATABASE = r'database-/JAN_25_2020/'

files = os.listdir(databaseFolder)
filecount = len(files)
print(filecount)

if filecount == 0:

    print("Looks like pickle rick is missing lets go download it. ")
    url = 'https://github.com/Vuln-Testing/utxodump/tree/master/JAN-25-2020'
    wget = download(url, 'database/')
else:
    print("Not empty", DATABASE)