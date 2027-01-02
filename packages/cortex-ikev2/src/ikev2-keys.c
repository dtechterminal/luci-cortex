/*
 * ikev2-keys: the certificates of the IKEv2 VPN, made on the router with the
 * OpenSSL that is there anyway.
 *
 *   ikev2-keys ca DIR NAME            DIR/ca.key and DIR/ca.crt, unless they
 *                                     are there
 *   ikev2-keys server DIR ID NAME...  DIR/server.key and DIR/server.crt for
 *                                     the identity ID and the names or
 *                                     addresses people connect to; only when
 *                                     they are missing, have other names or
 *                                     end soon
 *   ikev2-keys device DIR SID ID OUT  DIR/devices/SID.crt for a device, and
 *                                     its key with the certificates as OUT
 *                                     (PKCS #12; the password comes on stdin).
 *                                     The router keeps no copy of the key
 *   ikev2-keys root DIR               the CA's certificate as base64 (DER)
 *
 * Exit status: 0 done, 1 an error (said on stderr), 3 nothing to do.
 *
 * RSA, as the VPN settings of Android take nothing else. A PKCS #12 file is
 * sealed with 3DES and SHA-1, the only way Apple and Android read: it is
 * never stored, and the profile around it holds the password as well.
 *
 * Licensed to the public under the Apache License 2.0.
 */
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/pem.h>
#include <openssl/pkcs12.h>
#include <openssl/rand.h>
#include <openssl/rsa.h>
#include <openssl/x509v3.h>

#define BITS		3072
#define CA_DAYS		7300
/* Apple takes no server certificate that is valid for more than 825 days */
#define SERVER_DAYS	824
#define RENEW_DAYS	90
#define DEVICE_DAYS	7300
#define NAMES_MAX	1024

static int die(const char *what)
{
	unsigned long e = ERR_peek_last_error();

	fprintf(stderr, "ikev2-keys: %s: %s\n", what, e ? ERR_reason_error_string(e) : strerror(errno));
	exit(1);
}

static char *path(const char *dir, const char *name)
{
	static char buf[4][512];
	static int i;
	char *p = buf[i++ % 4];

	if (snprintf(p, sizeof(buf[0]), "%s/%s", dir, name) >= (int)sizeof(buf[0]))
		die("the path is too long");
	return p;
}

/* a file is there whole or not at all, also after a power cut */
static FILE *begin(const char *file, int mode, char *tmp, size_t n)
{
	int fd;

	snprintf(tmp, n, "%s.new", file);
	unlink(tmp);
	fd = open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode);
	if (fd < 0)
		die(tmp);
	return fdopen(fd, "w");
}

static void end(FILE *f, const char *file, const char *tmp)
{
	if (fflush(f) || fsync(fileno(f)) || fclose(f) || rename(tmp, file))
		die(file);
}

static EVP_PKEY *new_key(void)
{
	EVP_PKEY *k = EVP_RSA_gen(BITS);

	return k ? k : (die("no key"), NULL);
}

static void put_key(const char *file, EVP_PKEY *k)
{
	char tmp[520];
	FILE *f = begin(file, 0600, tmp, sizeof(tmp));

	if (!PEM_write_PrivateKey(f, k, NULL, NULL, 0, NULL, NULL))
		die(file);
	end(f, file, tmp);
}

static void put_cert(const char *file, X509 *c)
{
	char tmp[520];
	FILE *f = begin(file, 0644, tmp, sizeof(tmp));

	if (!PEM_write_X509(f, c))
		die(file);
	end(f, file, tmp);
}

static EVP_PKEY *get_key(const char *file)
{
	FILE *f = fopen(file, "r");
	EVP_PKEY *k = f ? PEM_read_PrivateKey(f, NULL, NULL, NULL) : NULL;

	if (f)
		fclose(f);
	return k;
}

static X509 *get_cert(const char *file)
{
	FILE *f = fopen(file, "r");
	X509 *c = f ? PEM_read_X509(f, NULL, NULL, NULL) : NULL;

	if (f)
		fclose(f);
	return c;
}

static void extension(X509 *c, X509 *ca, int nid, const char *value)
{
	X509V3_CTX v;
	X509_EXTENSION *e;

	X509V3_set_ctx_nodb(&v);
	X509V3_set_ctx(&v, ca, c, NULL, NULL, 0);
	e = X509V3_EXT_conf_nid(NULL, &v, nid, value);
	if (!e || !X509_add_ext(c, e, -1))
		die("extension");
	X509_EXTENSION_free(e);
}

static X509 *new_cert(EVP_PKEY *key, const char *name, int days, X509 *ca)
{
	X509 *c = X509_new();
	unsigned char serial[16];
	BIGNUM *n;
	X509_NAME *s = X509_NAME_new();

	if (!c || !s || RAND_bytes(serial, sizeof(serial)) != 1)
		die("certificate");
	serial[0] &= 0x7f;
	n = BN_bin2bn(serial, sizeof(serial), NULL);
	if (!n || !BN_to_ASN1_INTEGER(n, X509_get_serialNumber(c)))
		die("certificate");
	BN_free(n);
	X509_set_version(c, X509_VERSION_3);
	/* a day back: the clock of a device may be behind */
	X509_time_adj_ex(X509_getm_notBefore(c), -1, 0, NULL);
	X509_time_adj_ex(X509_getm_notAfter(c), days - 1, 0, NULL);
	if (!X509_NAME_add_entry_by_txt(s, "CN", MBSTRING_UTF8, (const unsigned char *)name, -1, -1, 0) ||
	    !X509_set_subject_name(c, s) ||
	    !X509_set_issuer_name(c, ca ? X509_get_subject_name(ca) : s) || !X509_set_pubkey(c, key))
		die("certificate");
	X509_NAME_free(s);
	return c;
}

static void sign(X509 *c, EVP_PKEY *key)
{
	if (!X509_sign(c, key, EVP_sha256()))
		die("signature");
}

static int is_ip(const char *s)
{
	unsigned char b[16];

	return inet_pton(AF_INET, s, b) == 1 || inet_pton(AF_INET6, s, b) == 1;
}

/* what may stand in a certificate as a name; nothing that OpenSSL would read as more than that */
static void check_name(const char *s)
{
	if (!*s || strlen(s) > 253 || strspn(s, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.:-") != strlen(s))
		die("a name has other characters");
}

/* "DNS:a,DNS:192.0.2.1,IP:192.0.2.1": Windows looks for an address among the DNS names */
static void alt_names(char *out, int n, char **names)
{
	size_t at = 0;
	int i;

	for (i = 0; i < n; i++) {
		check_name(names[i]);
		if (strchr(names[i], ':') && !is_ip(names[i]))
			die("not an address");
		at += snprintf(out + at, NAMES_MAX - at, "%sDNS:%s%s%s", at ? "," : "", names[i],
			       is_ip(names[i]) ? ",IP:" : "", is_ip(names[i]) ? names[i] : "");
		if (at >= NAMES_MAX)
			die("too many names");
	}
}

static void get_ca(const char *dir, X509 **c, EVP_PKEY **k)
{
	*c = get_cert(path(dir, "ca.crt"));
	*k = get_key(path(dir, "ca.key"));
	if (!*c || !*k || X509_check_private_key(*c, *k) != 1)
		die("the CA");
}

static int make_ca(const char *dir, const char *name)
{
	X509 *c = get_cert(path(dir, "ca.crt"));
	EVP_PKEY *k = get_key(path(dir, "ca.key"));

	if (c && k && X509_check_private_key(c, k) == 1)
		return 3;
	k = new_key();
	c = new_cert(k, name, CA_DAYS, NULL);
	extension(c, c, NID_basic_constraints, "critical,CA:TRUE,pathlen:0");
	extension(c, c, NID_key_usage, "critical,keyCertSign,cRLSign");
	extension(c, c, NID_subject_key_identifier, "hash");
	sign(c, k);
	/* the key first: a certificate without its key is made again */
	put_key(path(dir, "ca.key"), k);
	put_cert(path(dir, "ca.crt"), c);
	return 0;
}

/* the certificate is for exactly these names, from this CA, for its key, and lasts a while */
static int server_good(const char *dir, X509 *ca, EVP_PKEY *cak, const char *names)
{
	X509 *c = get_cert(path(dir, "server.crt"));
	EVP_PKEY *k = get_key(path(dir, "server.key"));
	int left = 0, since = 0, d, sec;
	X509_EXTENSION *want = X509V3_EXT_conf_nid(NULL, NULL, NID_subject_alt_name, names);
	int at = c ? X509_get_ext_by_NID(c, NID_subject_alt_name, -1) : -1;

	return c && k && want && at >= 0 && X509_check_private_key(c, k) == 1 && X509_verify(c, cak) == 1 &&
		!X509_NAME_cmp(X509_get_issuer_name(c), X509_get_subject_name(ca)) &&
		ASN1_TIME_diff(&left, &sec, NULL, X509_get0_notAfter(c)) && left >= RENEW_DAYS &&
		ASN1_TIME_diff(&d, &since, NULL, X509_get0_notBefore(c)) && d <= 0 && since <= 0 &&
		!ASN1_OCTET_STRING_cmp(X509_EXTENSION_get_data(want), X509_EXTENSION_get_data(X509_get_ext(c, at)));
}

static int make_server(const char *dir, int n, char **names)
{
	static char alt[NAMES_MAX];
	EVP_PKEY *cak, *k;
	X509 *ca, *c;

	alt_names(alt, n, names);
	get_ca(dir, &ca, &cak);
	if (server_good(dir, ca, cak, alt))
		return 3;
	k = get_key(path(dir, "server.key"));
	if (!k) {
		k = new_key();
		put_key(path(dir, "server.key"), k);
	}
	c = new_cert(k, names[0], SERVER_DAYS, ca);
	extension(c, ca, NID_basic_constraints, "critical,CA:FALSE");
	extension(c, ca, NID_key_usage, "critical,digitalSignature,keyEncipherment");
	extension(c, ca, NID_ext_key_usage, "serverAuth,1.3.6.1.5.5.8.2.2");
	extension(c, ca, NID_subject_key_identifier, "hash");
	extension(c, ca, NID_authority_key_identifier, "keyid");
	extension(c, ca, NID_subject_alt_name, alt);
	sign(c, cak);
	put_cert(path(dir, "server.crt"), c);
	return 0;
}

static int make_device(const char *dir, const char *sid, char *id, const char *out)
{
	static char alt[NAMES_MAX];
	char name[80], pass[128] = "", tmp[520];
	STACK_OF(X509) *chain = sk_X509_new_null();
	EVP_PKEY *cak, *k;
	X509 *ca, *c;
	PKCS12 *p;
	FILE *f;

	if (!*sid || strspn(sid, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_") != strlen(sid) || strlen(sid) > 32)
		die("the device's name");
	if (!fgets(pass, sizeof(pass), stdin))
		die("no password");
	pass[strcspn(pass, "\n")] = 0;
	if (strlen(pass) < 8)
		die("the password is short");
	alt_names(alt, 1, &id);
	get_ca(dir, &ca, &cak);
	k = new_key();
	c = new_cert(k, id, DEVICE_DAYS, ca);
	extension(c, ca, NID_basic_constraints, "critical,CA:FALSE");
	extension(c, ca, NID_key_usage, "critical,digitalSignature,keyEncipherment");
	extension(c, ca, NID_ext_key_usage, "clientAuth");
	extension(c, ca, NID_subject_key_identifier, "hash");
	extension(c, ca, NID_authority_key_identifier, "keyid");
	extension(c, ca, NID_subject_alt_name, alt);
	sign(c, cak);

	sk_X509_push(chain, ca);
	p = PKCS12_create(pass, id, k, c, chain, NID_pbe_WithSHA1And3_Key_TripleDES_CBC,
			  NID_pbe_WithSHA1And3_Key_TripleDES_CBC, 2048, -1, 0);
	if (!p || !PKCS12_set_mac(p, pass, -1, NULL, 0, 2048, EVP_sha1()))
		die("PKCS #12");
	f = begin(out, 0600, tmp, sizeof(tmp));
	if (!i2d_PKCS12_fp(f, p))
		die(out);
	end(f, out, tmp);
	/* the device counts from here on */
	snprintf(name, sizeof(name), "devices/%s.crt", sid);
	put_cert(path(dir, name), c);
	return 0;
}

static int show_root(const char *dir)
{
	X509 *c = get_cert(path(dir, "ca.crt"));
	unsigned char *der = NULL;
	int n = c ? i2d_X509(c, &der) : 0;
	char *b64 = n > 0 ? malloc(4 * (n + 2) / 3 + 4) : NULL;

	if (!b64)
		die("the CA");
	EVP_EncodeBlock((unsigned char *)b64, der, n);
	puts(b64);
	return 0;
}

int main(int argc, char **argv)
{
	umask(077);
	if (argc == 4 && !strcmp(argv[1], "ca"))
		return make_ca(argv[2], argv[3]);
	if (argc >= 4 && !strcmp(argv[1], "server"))
		return make_server(argv[2], argc - 3, argv + 3);
	if (argc == 6 && !strcmp(argv[1], "device"))
		return make_device(argv[2], argv[3], argv[4], argv[5]);
	if (argc == 3 && !strcmp(argv[1], "root"))
		return show_root(argv[2]);
	fprintf(stderr, "ikev2-keys: ca DIR NAME | server DIR ID NAME... | device DIR SID ID OUT | root DIR\n");
	return 1;
}
