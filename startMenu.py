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

def api():
    use_email = input("Do you want to send emails when address is found? Yes or No: ")

    if (use_email == 'No' or 'no'):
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
            if (use_email != 'No' or 'no'):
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
            #exec(open('api.py').read())
            api()
            exit
    elif eulaOptions == 0:
        print("Wrong answer peon")
        exit

def api():
    use_email = input("Do you want to send emails when address is found? Yes or No: ")

    if (use_email == 'No' or 'no'):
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
            if (use_email != 'No' or 'no'):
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