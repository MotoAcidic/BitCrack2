# BitCrack 2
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

def urlDownloads():
	def download_url(url):
		print("-----------------------------------------------------------")
		print("downloading: ",url)
		print("-----------------------------------------------------------")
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
		print("-----------------------------------------------------------")
		print(r)
		print("-----------------------------------------------------------")

def api():
    use_email = input("Do you want to send emails when address is found? Yes or No: ")

    if (use_email == 'No' or 'no' or 'N' or 'n'):
        print("No emails will be sent once keys are found but will be logged in the found.txt file.")
        time.sleep(5)
    else:
        sender_email = input("Type the username you would like to use to send emails through gmail: ")
        receiver_email = input("Type the email address you would like to receive found BTC: ")
        time.sleep(5)

    def generate_private_key(): 
	    """
	    Generate a random 32-byte hex integer which serves as a randomly 
	    generated Bitcoin private key.
	    Average Time: 0.0000061659 seconds
	    """
	    return binascii.hexlify(os.urandom(32)).decode('utf-8').upper()

    def private_key_to_public_key(private_key):
	    """
	    Accept a hex private key and convert it to its respective public key. 
	    Because converting a private key to a public key requires SECP256k1 ECDSA 
	    signing, this function is the most time consuming and is a bottleneck in 
	    the overall speed of the program.
	    Average Time: 0.0031567731 seconds
	    """
	    pk = PrivateKey().fromString(bytes.fromhex(private_key))
	    return '04' + pk.publicKey().toString().hex().upper()

    def public_key_to_address(public_key):
	    """
	    Accept a public key and convert it to its resepective P2PKH wallet address.
	    Average Time: 0.0000801390 seconds
	    """
	    output = []
	    alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
	    var = hashlib.new('ripemd160')
	    encoding = binascii.unhexlify(public_key.encode())
	    var.update(hashlib.sha256(encoding).digest())
	    var_encoded = ('00' + var.hexdigest()).encode()
	    digest = hashlib.sha256(binascii.unhexlify(var_encoded)).digest()
	    var_hex = '00' + var.hexdigest() + hashlib.sha256(digest).hexdigest()[0:8]
	    count = [char != '0' for char in var_hex].index(True) // 2
	    n = int(var_hex, 16)
	    while n > 0:
		    n, remainder = divmod(n, 58)
		    output.append(alphabet[remainder])
	    for i in range(count): output.append(alphabet[0])
	    return ''.join(output[::-1])

    def private_key_to_WIF(private_key):
	    """
	    Convert the hex private key into Wallet Import Format for easier wallet 
	    importing. This function is only called if a wallet with a balance is 
	    found. Because that event is rare, this function is not significant to the 
	    main pipeline of the program and is not timed.
	    """
	    digest = hashlib.sha256(binascii.unhexlify('80' + private_key)).hexdigest()
	    var = hashlib.sha256(binascii.unhexlify(digest)).hexdigest()
	    var = binascii.unhexlify('80' + private_key + var[0:8])
	    alphabet = chars = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
	    value = pad = 0
	    result = ''
	    for i, c in enumerate(var[::-1]): value += 256**i * c
	    while value >= len(alphabet):
		    div, mod = divmod(value, len(alphabet))
		    result, value = chars[mod] + result, div
	    result = chars[value] + result
	    for c in var:
		    if c == 0: pad += 1
		    else: break
	    return chars[0] * pad + result

    def get_balance(address):
        #TODO
        # Allow for the option between different api hosts
        try:
            response = requests.get("https://sochain.com/api/v2/address/BTC/" + str(address))
            #response = requests.get("https://chain.api.btc.com/v3/address/" + str(address))
            return float(response.json()['data']['balance']) 
        except:
            return -1

    def data_export(queue):
        while True:
            private_key = generate_private_key()
            public_key = private_key_to_public_key(private_key)
            address = public_key_to_address(public_key)
            data = (private_key, address)
            queue.put(data, block = False)

    def worker(queue):
        while True:
            if not queue.empty():
                data = queue.get(block = True)
                balance = get_balance(data[1])
                process(data, balance)

    def process(data, balance):
        private_key = data[0]
        address = data[1]
        if (balance == 0.00000000):
            print("{:<34}".format(str(address)) + " : " + str(balance))
        if (balance > 0.00000000):
            file = open("found.txt","a")
            file.write("address: " + str(address) + "\n" +
                       "private key: " + str(private_key) + "\n" +
                       "WIF private key: " + str(private_key_to_WIF(private_key)) + "\n" +
                       "public key: " + str(private_key_to_public_key(private_key)).upper() + "\n" +
                       "balance: " + str(balance) + "\n\n")
            file.close()
            if (use_email != 'No' or 'no' or 'N' or 'n'):
                subject = "Found Some BTC"
                body = "Attached is txt file with address info"
                message.attach(MIMEText(body, "plain"))
                filename = "found.txt"  # In same directory as script
                with open(filename, "rb") as attachment: # Open PDF file in binary mode
                        part = MIMEBase("application", "octet-stream")# Add file as application/octet-stream Email client can usually download this automatically as attachment
                        part.set_payload(attachment.read())
                        encoders.encode_base64(part)# Encode file in ASCII characters to send by email
                        part.add_header(# Add header as key/value pair to attachment part
					        "Content-Disposition",
					        f"attachment; filename= {filename}",
				        )
                        message.attach(part)# Add attachment to message and convert message to string
                        text = message.as_string()
                        context = ssl.create_default_context()# Log in to server using secure context and send email
                        with smtplib.SMTP_SSL("smtp.gmail.com", 465, context=context) as server:
                            server.login(sender_email, password)
                            server.sendmail(sender_email, receiver_email, text)

    def thread(iterator):
        processes = []
        data = Queue()
        data_factory = Process(target = data_export, args = (data,))
        data_factory.daemon = True
        processes.append(data_factory)
        data_factory.start()
        work = Process(target = worker, args = (data,))
        work.daemon = True
        processes.append(work)
        work.start()
        data_factory.join()

    if __name__ == '__main__':
        try:
            pool = ThreadPool(processes = multiprocessing.cpu_count()*2)
            pool.map(thread, range(0, 8)) # Limit to single CPU thread as we can only query 300 addresses per minute
        except:
            pool.close()
            exit()

def localDB():	
	databaseFolder = r'database'
	DATABASE = r'database/utxoDump/'

	# Check to see if the database folder is already empty or not
	files = os.listdir(databaseFolder)
	filecount = len(files)
	counter = 1
	os.remove('database/utxoDump/README.md')

	if filecount == 2:
		print("-----------------------------------------------------------")
		print("Looks like pickle rick is missing lets go download it. ")
		print("-----------------------------------------------------------")
		urlDownloads()

	use_email = input("Do you want to send emails when address is found? Yes or No: ")

	if (use_email == 'No' or 'no'):
		print("-----------------------------------------------------------")
		print("No emails will be sent once keys are found but will be logged in the found.txt file.")
		print("-----------------------------------------------------------")
		time.sleep(5)
	else:
		sender_email = input("Type the username you would like to use to send emails through gmail: ")
		password = input("Type your password for sending emails and press enter: ")
		receiver_email = input("Type the email address you would like to receive found BTC: ")

	coreCount = input("How many cores would you like to use? If you would like to use all cores type all: ")
	printCycle = input("How many address do you want searched before a log is prompted? ")

	if (coreCount == 'all' or ''):
		coreCount = cpu_count()
		cores = int(coreCount)
		print("-----------------------------------------------------------")
		print("Core count set to: " + str(coreCount))
		print("-----------------------------------------------------------")
	else:
		coreCount = coreCount
		cores = int(coreCount)
		print("-----------------------------------------------------------")
		print("Core count set to: " + str(coreCount))
		print("-----------------------------------------------------------")

	if printCycle:
		printCycle = printCycle
		printCycleNum = int(printCycle)
		print("-----------------------------------------------------------")
		print("Print cycle is: " + str(printCycle))
		print("-----------------------------------------------------------")
	else:
		printCycle = 5000
		printCycleNum = int(printCycle)
		print("-----------------------------------------------------------")
		print("Print cycle is: " + str(printCycle))
		print("-----------------------------------------------------------")

	def generate_private_key(): 
		"""
		Generate a random 32-byte hex integer which serves as a randomly 
		generated Bitcoin private key.
		Average Time: 0.0000061659 seconds
		"""
		return binascii.hexlify(os.urandom(32)).decode('utf-8').upper()

	def private_key_to_public_key(private_key):
		"""
		Accept a hex private key and convert it to its respective public key. 
		Because converting a private key to a public key requires SECP256k1 ECDSA 
		signing, this function is the most time consuming and is a bottleneck in 
		the overall speed of the program.
		Average Time: 0.0031567731 seconds
		"""
		pk = PrivateKey().fromString(bytes.fromhex(private_key))
		return '04' + pk.publicKey().toString().hex().upper()

	def public_key_to_address(public_key):
		"""
		Accept a public key and convert it to its resepective P2PKH wallet address.
		Average Time: 0.0000801390 seconds
		"""
		output = []
		alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
		var = hashlib.new('ripemd160')
		encoding = binascii.unhexlify(public_key.encode())
		var.update(hashlib.sha256(encoding).digest())
		var_encoded = ('00' + var.hexdigest()).encode()
		digest = hashlib.sha256(binascii.unhexlify(var_encoded)).digest()
		var_hex = '00' + var.hexdigest() + hashlib.sha256(digest).hexdigest()[0:8]
		count = [char != '0' for char in var_hex].index(True) // 2
		n = int(var_hex, 16)
		while n > 0:
			n, remainder = divmod(n, 58)
			output.append(alphabet[remainder])
		for i in range(count): output.append(alphabet[0])
		return ''.join(output[::-1])

	def process(private_key, public_key, address, database):
		"""
		Accept an address and query the database. If the address is found in the 
		database, then it is assumed to have a balance and the wallet data is 
		written to the hard drive. If the address is not in the database, then it 
		is assumed to be empty and printed to the user.
		Average Time: 0.0000026941 seconds
		"""
		global counter

		if address in database[0] or \
		   address in database[1] or \
		   address in database[2] or \
		   address in database[3]:
			context = ssl.create_default_context()
			with smtplib.SMTP_SSL(smtp_server, port, context=context) as server:
				server.login(sender_email, password)
				server.sendmail(sender_email, receiver_email, message)

			with open('found.txt', 'a') as file:
				file.write('hex private key: ' + str(private_key) + '\n' +
					   'WIF private key: ' + str(private_key_to_WIF(private_key)) + '\n' +
			      		   'public key: ' + str(public_key) + '\n' +
						   'address: ' + str(address) + '\n\n')
			
				if (sender_email != 'No' or 'no'):
					subject = "Found Some BTC"
					body = "Attached is txt file with address info"
					# Add body to email
					message.attach(MIMEText(body, "plain"))

					filename = "found.txt"  # In same directory as script

					# Open PDF file in binary mode
					with open(filename, "rb") as attachment:
							# Add file as application/octet-stream
							# Email client can usually download this automatically as attachment
							part = MIMEBase("application", "octet-stream")
							part.set_payload(attachment.read())
							# Encode file in ASCII characters to send by email    
					encoders.encode_base64(part)

					# Add header as key/value pair to attachment part
					part.add_header(
						"Content-Disposition",
						f"attachment; filename= {filename}",
					)

					# Add attachment to message and convert message to string
					message.attach(part)
					text = message.as_string()

					# Log in to server using secure context and send email
					context = ssl.create_default_context()
					with smtplib.SMTP_SSL("smtp.gmail.com", 465, context=context) as server:
						server.login(sender_email, password)
						server.sendmail(sender_email, receiver_email, text)
		else:
			counter = counter + 1
			#print(str(address), str(private_key_to_WIF(private_key)), str(counter))

		if (counter % printCycleNum) == 0:
			print(str(address), str(private_key_to_WIF(private_key)), str(counter))

	def private_key_to_WIF(private_key):
		"""
		Convert the hex private key into Wallet Import Format for easier wallet 
		importing. This function is only called if a wallet with a balance is 
		found. Because that event is rare, this function is not significant to the 
		main pipeline of the program and is not timed.
		"""
		digest = hashlib.sha256(binascii.unhexlify('80' + private_key)).hexdigest()
		var = hashlib.sha256(binascii.unhexlify(digest)).hexdigest()
		var = binascii.unhexlify('80' + private_key + var[0:8])
		alphabet = chars = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
		value = pad = 0
		result = ''
		for i, c in enumerate(var[::-1]): value += 256**i * c
		while value >= len(alphabet):
			div, mod = divmod(value, len(alphabet))
			result, value = chars[mod] + result, div
		result = chars[value] + result
		for c in var:
			if c == 0: pad += 1
			else: break
		return chars[0] * pad + result

	def main(database):
		"""
		Create the main pipeline by using an infinite loop to repeatedly call the 
		functions, while utilizing multiprocessing from __main__. Because all the 
		functions are relatively fast, it is better to combine them all into 
		one process.
		"""
		while True:
			private_key = generate_private_key()			# 0.0000061659 seconds
			public_key = private_key_to_public_key(private_key) 	# 0.0031567731 seconds
			address = public_key_to_address(public_key)		# 0.0000801390 seconds
			process(private_key, public_key, address, database) 	# 0.0000026941 seconds
										# --------------------
										# 0.0032457721 seconds

	if __name__ == '__main__':
		"""
		Deserialize the database and read into a list of sets for easier selection 
		and O(1) complexity. Initialize the multiprocessing to target the main 
		function with cpu_count() concurrent processes.
		"""
		database = [set() for _ in range(4)]
		count = len(os.listdir(DATABASE))
		half = count // 2
		quarter = half // 2
		for c, p in enumerate(os.listdir(DATABASE)):
			print('\rreading database: ' + str(c + 1) + '/' + str(count), end = ' ')
			with open(DATABASE + p, 'rb') as file:
				if c < half:
					if c < quarter: database[0] = database[0] | pickle.load(file)
					else: database[1] = database[1] | pickle.load(file)
				else:
					if c < half + quarter: database[2] = database[2] | pickle.load(file)
					else: database[3] = database[3] | pickle.load(file)
		print("-----------------------------------------------------------")
		print('DONE')
		print("-----------------------------------------------------------")
		print('database size: ' + str(sum(len(i) for i in database)));
		print("-----------------------------------------------------------")
		confirm = input("The current list size of address is above are you ready? Press enter to start hashing.")
		print("-----------------------------------------------------------")

		#for cpu in range(multiprocessing.cpu_count()):
		for cpu in range(cores):
			multiprocessing.Process(target = main, args = (database, )).start()

eula()
eulaOptions = int(input("Press 1 to Agree or 0 to Exit. "))

while eulaOptions != 0:
	if eulaOptions == 1:
		print("-----------------------------------------------------------")
		print("Thank you for not being stupid.")
		print("-----------------------------------------------------------")
		menu()
		menuOptions = int(input("Choose the cracking option to proced with. "))
		if menuOptions == 1:
			localDB()
			exit
		elif menuOptions == 2:
			api()
			exit
	elif eulaOptions == 0:
		print("-----------------------------------------------------------")
		print("Wrong answer peon")
		print("-----------------------------------------------------------")
		exit