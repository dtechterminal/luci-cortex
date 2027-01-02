/* Host test stub: minimal blobmsg types for compilation only */
#ifndef BLOBMSG_STUB_H
#define BLOBMSG_STUB_H

#include <stdint.h>
#include <stdio.h>
#include <stdbool.h>
#include <string.h>
#include <stdlib.h>

enum blobmsg_type {
	BLOBMSG_TYPE_UNSPEC,
	BLOBMSG_TYPE_ARRAY,
	BLOBMSG_TYPE_TABLE,
	BLOBMSG_TYPE_STRING,
	BLOBMSG_TYPE_INT64,
	BLOBMSG_TYPE_INT32,
	BLOBMSG_TYPE_INT16,
	BLOBMSG_TYPE_INT8,
	BLOBMSG_TYPE_BOOL = BLOBMSG_TYPE_INT8,
	__BLOBMSG_TYPE_LAST,
};

static const char *want_name;
static const char *want_val = "";
/* several at once: name, value, name, value, ..., NULL */
static const char *const *want_args;

struct blob_attr {
	uint32_t id_len;
	char data[0];
};

struct blob_buf {
	struct blob_attr *head;
	void *buf;
	int buflen;
};

struct blobmsg_policy {
	const char *name;
	enum blobmsg_type type;
};

static inline void blob_buf_init(struct blob_buf *buf, int id)
	{ (void)buf; (void)id; memset(buf, 0, sizeof(*buf)); }
static inline void *blob_data(struct blob_attr *a)
	{ (void)a; return NULL; }
static inline int blob_len(struct blob_attr *a)
	{ (void)a; return 0; }
static inline void *blobmsg_open_array(struct blob_buf *b, const char *n)
	{ (void)b; (void)n; return NULL; }
static inline void *blobmsg_open_table(struct blob_buf *b, const char *n)
	{ (void)b; (void)n; return NULL; }
static inline void blobmsg_close_array(struct blob_buf *b, void *c)
	{ (void)b; (void)c; }
static inline void blobmsg_close_table(struct blob_buf *b, void *c)
	{ (void)b; (void)c; printf("\n"); }
static inline void blobmsg_add_string(struct blob_buf *b, const char *n, const char *v)
	{ (void)b; printf("%s=%s ", n, v); }
static inline void blobmsg_add_u32(struct blob_buf *b, const char *n, uint32_t v)
	{ (void)b; printf("%s=%u ", n ? n : "", v); }
static inline void blobmsg_add_u64(struct blob_buf *b, const char *n, uint64_t v)
	{ (void)b; (void)n; (void)v; }
static inline void blobmsg_add_u8(struct blob_buf *b, const char *n, bool v)
	{ (void)b; (void)n; (void)v; }
static inline int blobmsg_parse(const struct blobmsg_policy *p, int n,
	struct blob_attr **tb, void *d, int l)
	{ (void)d; (void)l; for(int i=0;i<n;i++){tb[i]=NULL;if(want_name&&!strcmp(p[i].name,want_name))tb[i]=(struct blob_attr*)1;
		for(int k=0;want_args&&want_args[k];k+=2)if(!strcmp(p[i].name,want_args[k]))tb[i]=(struct blob_attr*)(uintptr_t)(k+2);} return 0; }
static inline const char *blobmsg_get_string(struct blob_attr *a)
	{ return (uintptr_t)a > 1 ? want_args[(uintptr_t)a - 1] : want_val; }
static inline uint32_t blobmsg_get_u32(struct blob_attr *a)
	{ return (uintptr_t)a > 1 ? (uint32_t)strtoul(want_args[(uintptr_t)a - 1], NULL, 10) : 0; }
static inline bool blobmsg_get_bool(struct blob_attr *a)
	{ (void)a; return false; }
static inline int blobmsg_data_len(struct blob_attr *a)
	{ (void)a; return 0; }
static inline int blobmsg_type(struct blob_attr *a)
	{ (void)a; return BLOBMSG_TYPE_UNSPEC; }

/* stub: never iterates (the test exercises direction functions directly) */
#define blobmsg_for_each_attr(pos, attr, rem) \
	for ((rem) = 0, (pos) = NULL; (rem); )

#endif
