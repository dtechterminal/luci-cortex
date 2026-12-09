// SPDX-License-Identifier: GPL-2.0-only
/*
 * cortex-sigverify: checks a hybrid release signature (Ed25519 and
 * ML-DSA-65, both must verify) over a file, for cortex-update.
 *
 *   cortex-sigverify KEYDIR SIGFILE FILE
 *
 * KEYDIR holds the trusted public keys, one PEM SubjectPublicKeyInfo per
 * *.pem file. A key's algorithm comes from its type, its key id from its
 * DER: the first 8 bytes of SHA-256 over the SubjectPublicKeyInfo, in
 * lower-case hex. Key files of other types, or that do not load, are
 * skipped, so a later key type cannot break this version.
 *
 * SIGFILE, release signature format v1 (the signer lives in the firmware
 * repository, g2425g-openwrt, and follows the same format):
 *   - ASCII text, LF line endings, at most SIG_MAX bytes
 *   - line 1 is exactly HEADER
 *   - every further non-empty line is "<alg> <keyid> <base64>", single
 *     spaces: a pure signature over FILE's bytes (pure Ed25519; pure
 *     ML-DSA-65 with an empty context), as openssl pkeyutl -sign -rawin
 *     makes it, in standard base64 on one line
 *   - lines of other algorithms are ignored (later formats add some)
 *
 * FILE is valid when at least one ed25519 line and one ml-dsa-65 line
 * verify under trusted keys whose key id the line names. Lines naming a
 * key that is not trusted are ignored (key rotation). A line of a known
 * algorithm that is malformed, or that names a trusted key but does not
 * verify, makes the whole file invalid.
 *
 * Exit 0: valid. 1: invalid. 2: usage or a file that cannot be read.
 * Anything but 0 prints one line with the reason on stderr.
 */
#define _POSIX_C_SOURCE 200809L

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <openssl/bio.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/pem.h>
#include <openssl/x509.h>

#define HEADER "g2425g-signature v1"
#define SIG_MAX 65536			/* the signature file */
#define DATA_MAX (1024 * 1024)		/* the signed file */
#define KEY_FILE_MAX 65536
#define KEYS_MAX 32
#define SPKI_MAX 4096
#define KEYID_LEN 16

enum { ALG_ED25519, ALG_MLDSA65, ALG_N };

static const struct {
	const char *name;	/* in the signature file */
	const char *type;	/* OpenSSL's key type */
	size_t siglen;
} ALGS[ALG_N] = {
	[ALG_ED25519] = { "ed25519", "ED25519", 64 },
	[ALG_MLDSA65] = { "ml-dsa-65", "ML-DSA-65", 3309 },
};

struct key {
	EVP_PKEY *pkey;
	int alg;
	char id[KEYID_LEN + 1];
};

static struct key keys[KEYS_MAX];
static int nkeys;
/* a decoded signature: the longest base64 a SIG_MAX file can hold */
static unsigned char sigbuf[SIG_MAX / 4 * 3];

static int fail(int rc, const char *fmt, ...)
{
	va_list ap;

	fputs("cortex-sigverify: ", stderr);
	va_start(ap, fmt);
	vfprintf(stderr, fmt, ap);
	va_end(ap);
	fputc('\n', stderr);

	return rc;
}

/* a regular file of at most max bytes -> a buffer (NUL after the end) */
static unsigned char *read_file(const char *path, size_t max, size_t *len, const char **why)
{
	unsigned char *buf;
	struct stat st;
	size_t size, got = 0;
	ssize_t n;
	char extra;
	int fd;

	fd = open(path, O_RDONLY | O_NOCTTY | O_NONBLOCK | O_CLOEXEC);
	if (fd < 0) {
		*why = strerror(errno);
		return NULL;
	}

	if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
		close(fd);
		*why = "not a regular file";
		return NULL;
	}

	if (st.st_size < 0 || (unsigned long long)st.st_size > max) {
		close(fd);
		*why = "too large";
		return NULL;
	}

	size = (size_t)st.st_size;
	buf = malloc(size + 1);
	if (!buf) {
		close(fd);
		*why = "out of memory";
		return NULL;
	}

	while (got < size) {
		n = read(fd, buf + got, size - got);
		if (n < 0 && errno == EINTR)
			continue;
		if (n <= 0)
			break;
		got += (size_t)n;
	}

	if (got != size || read(fd, &extra, 1) != 0) {
		close(fd);
		free(buf);
		*why = "changed while it was read";
		return NULL;
	}

	close(fd);
	buf[got] = 0;
	*len = got;

	return buf;
}

/* never ask for a pass phrase */
static int no_pass(char *buf, int size, int rw, void *u)
{
	(void)buf; (void)size; (void)rw; (void)u;

	return 0;
}

/* lower-case hex of the first 8 bytes of SHA-256 over the key's SPKI DER */
static int key_id(EVP_PKEY *pk, char out[KEYID_LEN + 1])
{
	static const char hex[] = "0123456789abcdef";
	unsigned char der[SPKI_MAX], md[EVP_MAX_MD_SIZE], *p = der;
	unsigned int mdlen = 0;
	int n = i2d_PUBKEY(pk, NULL);

	if (n <= 0 || n > SPKI_MAX || i2d_PUBKEY(pk, &p) != n)
		return -1;
	if (!EVP_Digest(der, (size_t)n, md, &mdlen, EVP_sha256(), NULL) || mdlen < KEYID_LEN / 2)
		return -1;

	for (int i = 0; i < KEYID_LEN / 2; i++) {
		out[2 * i] = hex[md[i] >> 4];
		out[2 * i + 1] = hex[md[i] & 15];
	}
	out[KEYID_LEN] = 0;

	return 0;
}

/* the trusted keys of dir; 0, or an exit code */
static int load_keys(const char *dir)
{
	char path[4096];
	struct dirent *e;
	DIR *d = opendir(dir);

	if (!d)
		return fail(2, "cannot open the key directory %s: %s", dir, strerror(errno));

	while ((e = readdir(d)) != NULL) {
		size_t l = strlen(e->d_name), len;
		const char *why;
		unsigned char *pem;
		EVP_PKEY *pk = NULL;
		BIO *b;
		int alg = -1, n;

		if (e->d_name[0] == '.' || l < 5 || strcmp(e->d_name + l - 4, ".pem") != 0)
			continue;

		if (nkeys >= KEYS_MAX) {
			closedir(d);
			return fail(2, "more than %d key files in %s", KEYS_MAX, dir);
		}

		n = snprintf(path, sizeof(path), "%s/%s", dir, e->d_name);
		if (n < 0 || (size_t)n >= sizeof(path))
			continue;

		pem = read_file(path, KEY_FILE_MAX, &len, &why);
		if (!pem)
			continue;

		b = BIO_new_mem_buf(pem, (int)len);
		if (b)
			pk = PEM_read_bio_PUBKEY(b, NULL, no_pass, NULL);
		BIO_free(b);
		free(pem);
		ERR_clear_error();

		if (!pk)
			continue;

		for (int a = 0; a < ALG_N; a++)
			if (EVP_PKEY_is_a(pk, ALGS[a].type))
				alg = a;

		if (alg < 0 || key_id(pk, keys[nkeys].id) != 0) {
			EVP_PKEY_free(pk);
			ERR_clear_error();
			continue;
		}

		keys[nkeys].pkey = pk;
		keys[nkeys].alg = alg;
		nkeys++;
	}

	closedir(d);

	return 0;
}

static int b64_char(unsigned char c)
{
	return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '+' || c == '/';
}

/*
 * One line after the header (not empty, no LF): 0 when it verifies or is
 * ignored (ok[] marks what verified), or an exit code.
 */
static int check_line(const char *line, size_t len, int no,
		      const unsigned char *data, size_t dlen, int ok[ALG_N])
{
	const char *sp = memchr(line, ' ', len), *id, *b64;
	size_t alen = sp ? (size_t)(sp - line) : len, blen, want, pad = 0;
	int alg = -1, dec, trusted = 0;

	for (int a = 0; a < ALG_N; a++)
		if (alen == strlen(ALGS[a].name) && memcmp(line, ALGS[a].name, alen) == 0)
			alg = a;

	if (alg < 0)
		return 0;	/* another algorithm: not ours to check */

	/* "<alg> <16 hex> <base64>" */
	if (len < alen + 1 + KEYID_LEN + 1 + 4)
		return fail(1, "line %d: malformed %s line", no, ALGS[alg].name);

	id = line + alen + 1;
	for (int i = 0; i < KEYID_LEN; i++)
		if (!((id[i] >= '0' && id[i] <= '9') || (id[i] >= 'a' && id[i] <= 'f')))
			return fail(1, "line %d: the key id is not 16 lower-case hex digits", no);

	if (id[KEYID_LEN] != ' ')
		return fail(1, "line %d: malformed %s line", no, ALGS[alg].name);

	b64 = id + KEYID_LEN + 1;
	blen = len - (size_t)(b64 - line);
	want = 4 * ((ALGS[alg].siglen + 2) / 3);

	if (blen != want)
		return fail(1, "line %d: the %s signature has %zu base64 characters, not %zu",
			    no, ALGS[alg].name, blen, want);

	if (b64[blen - 1] == '=')
		pad = b64[blen - 2] == '=' ? 2 : 1;

	for (size_t i = 0; i < blen - pad; i++)
		if (!b64_char((unsigned char)b64[i]))
			return fail(1, "line %d: the signature is not base64", no);

	dec = EVP_DecodeBlock(sigbuf, (const unsigned char *)b64, (int)blen);
	if (dec < 0 || (size_t)dec < pad || (size_t)dec - pad != ALGS[alg].siglen)
		return fail(1, "line %d: the signature is not base64 of %zu bytes", no, ALGS[alg].siglen);

	for (int k = 0; k < nkeys; k++) {
		EVP_MD_CTX *c;
		int good;

		if (memcmp(keys[k].id, id, KEYID_LEN) != 0)
			continue;

		if (keys[k].alg != alg)
			return fail(1, "line %d: key %s is a %s key, not %s", no, keys[k].id,
				    ALGS[keys[k].alg].name, ALGS[alg].name);

		c = EVP_MD_CTX_new();
		good = c && EVP_DigestVerifyInit_ex(c, NULL, NULL, NULL, NULL, keys[k].pkey, NULL) == 1 &&
			EVP_DigestVerify(c, sigbuf, ALGS[alg].siglen, data, dlen) == 1;
		EVP_MD_CTX_free(c);
		ERR_clear_error();

		if (!good)
			return fail(1, "line %d: the %s signature of key %s does not verify",
				    no, ALGS[alg].name, keys[k].id);

		trusted = 1;
	}

	if (trusted)
		ok[alg] = 1;

	return 0;
}

static int check(const char *sigfile, const char *file)
{
	const size_t hl = strlen(HEADER);
	unsigned char *sig, *data;
	size_t slen, dlen, at;
	const char *why;
	int ok[ALG_N] = { 0 }, rc = 0, no = 1;

	data = read_file(file, DATA_MAX, &dlen, &why);
	if (!data)
		return fail(2, "cannot read %s: %s", file, why);

	sig = read_file(sigfile, SIG_MAX, &slen, &why);
	if (!sig) {
		free(data);
		return fail(strcmp(why, "too large") ? 2 : 1, "cannot read %s: %s", sigfile, why);
	}

	for (size_t i = 0; i < slen && !rc; i++)
		if (sig[i] != '\n' && (sig[i] < 0x20 || sig[i] > 0x7e))
			rc = fail(1, "the signature file is not ASCII text with LF line ends (byte 0x%02x at %zu)", sig[i], i);

	if (!rc && (slen < hl || memcmp(sig, HEADER, hl) != 0 || (slen > hl && sig[hl] != '\n')))
		rc = fail(1, "the first line is not \"%s\"", HEADER);

	for (at = hl + 1; !rc && at < slen; ) {
		const unsigned char *nl = memchr(sig + at, '\n', slen - at);
		size_t l = nl ? (size_t)(nl - (sig + at)) : slen - at;

		no++;
		if (l)
			rc = check_line((const char *)sig + at, l, no, data, dlen, ok);
		at += l + 1;
	}

	if (!rc && !ok[ALG_ED25519])
		rc = fail(1, "no ed25519 signature of a trusted key");
	if (!rc && !ok[ALG_MLDSA65])
		rc = fail(1, "no ml-dsa-65 signature of a trusted key");

	free(sig);
	free(data);

	return rc;
}

int main(int argc, char **argv)
{
	int rc;

	if (argc != 4)
		return fail(2, "usage: cortex-sigverify KEYDIR SIGFILE FILE");

	rc = load_keys(argv[1]);
	if (!rc)
		rc = check(argv[2], argv[3]);

	for (int k = 0; k < nkeys; k++)
		EVP_PKEY_free(keys[k].pkey);

	return rc;
}
