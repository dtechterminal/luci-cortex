/* acceptance test: build with FLOWD pointing at the daemon source */
#define main m
#include FLOWD
#undef main
static int bad;
#define OK(c,...) do{printf("%s ",(c)?"ok  ":"FAIL");printf(__VA_ARGS__);printf("\n");if(!(c))bad++;}while(0)
typedef int(*H)(struct ubus_context*,struct ubus_object*,struct ubus_request_data*,const char*,struct blob_attr*);
static char out[4000000];
static const char*call(H h,const char*n,const char*v){fflush(stdout);int o=dup(1);FILE*t=tmpfile();dup2(fileno(t),1);want_name=n;want_val=v?v:"";h(0,0,0,0,0);fflush(stdout);dup2(o,1);close(o);rewind(t);size_t r=fread(out,1,sizeof out-1,t);out[r]=0;fclose(t);return out;}
static unsigned total(const char*s){const char*p=NULL,*q=s;while((q=strstr(q,"total="))){p=q;q++;}return p?atoi(p+6):999999;}
static void add(uint8_t a,uint8_t b,uint8_t c,uint8_t d,uint16_t port,const char*name){struct flow_entry f={0};f.family=AF_INET;f.proto=6;f.dport=port;f.start=1;f.src[0]=192;f.src[1]=168;f.src[2]=1;f.src[3]=10;f.dst[0]=a;f.dst[1]=b;f.dst[2]=c;f.dst[3]=d;if(name){f.hostname_idx=dns_host_intern(name,strlen(name));f.hostname_gen=dns_host_gen[f.hostname_idx];}f.dst_country=geoip_country(f.dst,AF_INET);ring_write(&f);}
int first_main(int c,char**v){ring_cap=4096;ring_mask=4095;ring=calloc(4096,sizeof*ring);geoip_load(&geoip_v4,v[1]);geoip_load(&geoip_v6,v[2]);
 /* 1 names never wrong after reuse */
 dns_init(2048,4096);static struct{uint16_t i;uint8_t g;}k[5000];char n[40];
 for(int i=0;i<5000;i++){snprintf(n,40,"h%d.example.net",i);k[i].i=dns_host_intern(n,strlen(n));k[i].g=dns_host_gen[k[i].i];uint8_t a[16]={11,0,i>>8,i};dns_cache_put(a,AF_INET,k[i].i);}
 int w=0,wa=0,last=0;for(int i=0;i<5000;i++){snprintf(n,40,"h%d.example.net",i);struct flow_entry f={0};f.hostname_idx=k[i].i;f.hostname_gen=k[i].g;const char*h=flow_hostname(&f);if(h&&strcmp(h,n))w++;uint8_t a[16]={11,0,i>>8,i};uint16_t x=dns_cache_get(a,AF_INET);if(x&&strcmp(dns_hosts[x],n))wa++;if(i>=4000&&x&&!strcmp(dns_hosts[x],n))last++;}
 OK(w==0,"flows showing another site's name: %d of 5000",w);OK(wa==0,"addresses giving another site's name: %d of 5000",wa);OK(last>950,"names found among the last 1000: %d",last);
 /* 2 counts */
 for(int i=0;i<20;i++)add(20,0,0,i+1,1000+i,NULL);
 for(int i=0;i<500;i++)add(1,1,1,1,443,"one.example.net");   /* newest */
 for(int i=0;i<12;i++)add(30,0,0,i+1,2000+i,NULL);
 const char*o=call(handle_counts,0,0);OK(strstr(o,"1.1.1.1=500 ")!=NULL,"counts: destination with 500 of 532 flows is in the list");OK(strstr(o,"443=500 ")!=NULL,"counts: port 443 is in the list");
 /* 3 filters */
 OK(total(call(handle_query,"src","one.example.net"))==0,"query src=<name of the destination> returns %u, want 0",total(out));
 OK(total(call(handle_query,"dst","one.example"))==500,"query dst=one.example returns %u, want 500",total(out));
 OK(total(call(handle_query,"search","One.Example"))==500,"query search=One.Example returns %u, want 500",total(out));
 OK(total(call(handle_query,"country","QQ"))==0,"query country=QQ returns %u, want 0",total(out));
 OK(total(call(handle_query,"proto","tcp"))==532,"query proto=tcp returns %u, want 532",total(out));
 OK(total(call(handle_query,"filter","nonsense"))==0,"query filter=nonsense returns %u, want 0",total(out));
 OK(total(call(handle_query,"direction","nonsense"))==0,"query direction=nonsense returns %u, want 0",total(out));
 printf("%d failed\n",bad);return bad?1:0;}
